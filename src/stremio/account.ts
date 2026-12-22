import * as z from 'zod/v4';
import { deleteConfig, readConfig, writeConfig } from '../config.js';
import { fetchJson, HttpError, SessionExpiredError, UserError } from '../http.js';
import { AddonListSchema, type AddonList } from './addons.js';

const API_URL = 'https://api.strem.io/api';
const LINK_URL = 'https://link.stremio.com/api/v2';
const SESSION_NOT_FOUND = 1;
const LINK_LIFETIME_MS = 10 * 60_000;

export const NOT_CONNECTED =
  'No Stremio account is connected. Call stremio_connect to get a sign-in link, or set the STREMIO_ADDONS environment variable to a comma-separated list of addon manifest URLs.';
const SESSION_EXPIRED = 'The Stremio session has expired. Call stremio_connect to sign in again.';

export interface Link {
  code: string;
  url: string;
  createdAt: number;
}

export const isFresh = (link: Link): boolean => Date.now() - link.createdAt < LINK_LIFETIME_MS;

export interface LibraryStatus {
  inLibrary: boolean;
  timesWatched: number;
  lastWatched: string | null;
}

const LinkSchema = z.object({ result: z.object({ code: z.string(), link: z.url({ protocol: /^https$/ }) }) });
const LinkReadSchema = z.object({ result: z.object({ authKey: z.string().min(1) }) });
const UserSchema = z.object({ email: z.string().nullish() });
const LibraryItemSchema = z.object({
  _id: z.string(),
  name: z.string().catch(''),
  type: z.string(),
  removed: z.boolean().nullish(),
  temp: z.boolean().nullish(),
  _mtime: z.string().nullish().catch(null),
  state: z
    .object({
      timesWatched: z.number().nullish().catch(null),
      flaggedWatched: z.number().nullish().catch(null),
      lastWatched: z.string().nullish().catch(null),
      timeOffset: z.number().nullish().catch(null),
      duration: z.number().nullish().catch(null),
      video_id: z.string().nullish().catch(null),
    })
    .nullish(),
});
export type LibraryItem = z.infer<typeof LibraryItemSchema>;

const AUTH_FILE = 'auth.json';
const AuthSchema = z.object({ authKey: z.string().min(1) });

async function callApi(method: string, body: Record<string, unknown>): Promise<unknown> {
  const response = (await fetchJson(`${API_URL}/${method}`, { body })) as {
    result?: unknown;
    error?: { code?: number; message?: string };
  };
  if (response.error) {
    if (response.error.code === SESSION_NOT_FOUND) throw new SessionExpiredError(SESSION_EXPIRED);
    throw new UserError(`Stremio refused the request: ${response.error.message ?? 'unknown error'}`);
  }
  return response.result;
}

export class Account {
  private pendingLink: Link | null = null;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  get usesEnvironmentKey(): boolean {
    return Boolean(this.env.STREMIO_AUTH_KEY);
  }

  /** The saved key. Also finishes a sign-in the user has just approved in the browser. */
  async authKey(): Promise<string | null> {
    if (this.env.STREMIO_AUTH_KEY) return this.env.STREMIO_AUTH_KEY;
    if (this.pendingLink && isFresh(this.pendingLink)) {
      const key = await this.completeLink(this.pendingLink);
      if (key) return key;
    }
    return this.readKey();
  }

  async startLink(): Promise<Link> {
    if (this.pendingLink && isFresh(this.pendingLink)) return this.pendingLink;
    const { result } = LinkSchema.parse(await fetchJson(`${LINK_URL}/create?type=Create`));
    this.pendingLink = { code: result.code, url: result.link, createdAt: Date.now() };
    return this.pendingLink;
  }

  /** Returns null while the user has not approved the link yet. */
  async completeLink(link: Link): Promise<string | null> {
    const response = await fetchJson(`${LINK_URL}/read?type=Read&code=${encodeURIComponent(link.code)}`).catch(
      (error: unknown) => {
        if (error instanceof HttpError) return null;
        throw error;
      },
    );
    const parsed = LinkReadSchema.safeParse(response);
    if (!parsed.success) return null;
    await this.saveKey(parsed.data.result.authKey);
    this.pendingLink = null;
    return parsed.data.result.authKey;
  }

  /** Throws a SessionExpiredError when the session has expired. */
  async email(authKey: string): Promise<string | null> {
    return UserSchema.parse(await callApi('getUser', { type: 'GetUser', authKey })).email ?? null;
  }

  async addons(authKey: string): Promise<AddonList> {
    const result = await callApi('addonCollectionGet', { type: 'AddonCollectionGet', authKey, update: true });
    return AddonListSchema.parse(result);
  }

  /** The whole library, or only the given ids. Unreadable items are left out. */
  async library(authKey: string, ids: readonly string[] | 'all'): Promise<LibraryItem[]> {
    const result = await callApi('datastoreGet', {
      authKey,
      collection: 'libraryItem',
      ids: ids === 'all' ? [] : ids,
      all: ids === 'all',
    });
    return z.array(z.unknown()).parse(result).flatMap((item) => LibraryItemSchema.safeParse(item).data ?? []);
  }

  async libraryStatus(authKey: string, id: string): Promise<LibraryStatus> {
    const item = (await this.library(authKey, [id]))[0];
    return {
      inLibrary: Boolean(item && !item.removed && !item.temp),
      timesWatched: item?.state?.timesWatched ?? 0,
      lastWatched: item?.state?.lastWatched || null,
    };
  }

  /** Closes the session on Stremio's side, then forgets it here. */
  async disconnect(): Promise<boolean> {
    this.pendingLink = null;
    const key = await this.readKey();
    if (!key) return false;
    try {
      await callApi('logout', { type: 'Logout', authKey: key });
    } catch (error) {
      // An expired session needs no logout; anything else must not hide a live key.
      if (!(error instanceof SessionExpiredError)) throw error;
    }
    await this.forgetKey();
    return true;
  }

  async forgetKey(): Promise<void> {
    await deleteConfig(AUTH_FILE, this.env);
  }

  private async readKey(): Promise<string | null> {
    return AuthSchema.safeParse(await readConfig(AUTH_FILE, this.env)).data?.authKey ?? null;
  }

  private async saveKey(authKey: string): Promise<void> {
    await writeConfig(AUTH_FILE, { authKey }, this.env);
  }
}
