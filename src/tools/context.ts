import { HttpError, UserError } from '../http.js';
import { AddonClient, loadAddonsFromUrls, type AddonList, type TitleType } from '../stremio/addons.js';
import { Account, NOT_CONNECTED } from '../stremio/account.js';
import { getTitle, pickMatch, searchTitles, type Title, type TitleDetails } from '../stremio/cinemeta.js';
import { OriginalLanguages } from '../originalLanguage.js';

export interface Context {
  env: NodeJS.ProcessEnv;
  account: Account;
  client: AddonClient;
  originals: OriginalLanguages;
  /** The addon list, kept for a minute */
  addonList: { key: string | null; at: number; list: Promise<AddonList> } | null;
}

const ADDON_LIST_LIFETIME_MS = 60_000;

export function createContext(env: NodeJS.ProcessEnv): Context {
  return { env, account: new Account(env), client: new AddonClient(), originals: new OriginalLanguages(env), addonList: null };
}

export const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

export function errorMessage(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof HttpError) return `Stremio could not be reached (${error.message}). Try again in a moment.`;
  console.error(error);
  return 'Unexpected answer from Stremio. The details are in the server log.';
}

/** Turns every failure into a readable tool error. */
export function guarded<Args extends unknown[], Result extends object>(handler: (...args: Args) => Promise<Result>) {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (error) {
      return { ...text(errorMessage(error)), isError: true };
    }
  };
}

async function fetchAddonList({ account, env }: Context, authKey: string | null): Promise<AddonList> {
  const [fromAccount, fromUrls] = await Promise.all([
    authKey ? account.addons(authKey) : { addons: [], unreadable: 0 },
    env.STREMIO_ADDONS ? loadAddonsFromUrls(env.STREMIO_ADDONS) : [],
  ]);
  const known = new Set(fromAccount.addons.map((addon) => addon.transportUrl));
  return {
    addons: [...fromAccount.addons, ...fromUrls.filter((addon) => !known.has(addon.transportUrl))],
    unreadable: fromAccount.unreadable,
  };
}

export async function loadAddons(context: Context, options: { isFresh?: boolean } = {}): Promise<AddonList & { authKey: string | null }> {
  const authKey = await context.account.authKey();
  if (!authKey && !context.env.STREMIO_ADDONS) throw new UserError(NOT_CONNECTED);
  const saved = context.addonList;
  const isUsable = saved && !options.isFresh && saved.key === authKey && Date.now() - saved.at < ADDON_LIST_LIFETIME_MS;
  const entry = isUsable ? saved : { key: authKey, at: Date.now(), list: fetchAddonList(context, authKey) };
  context.addonList = entry;
  try {
    return { ...(await entry.list), authKey };
  } catch (error) {
    if (context.addonList === entry) context.addonList = null;
    throw error;
  }
}

export interface ResolvedTitle {
  details: TitleDetails;
  isCertain: boolean;
  others: Title[];
}

export async function resolveTitle(input: { title?: string | undefined; imdbId?: string | undefined; type?: TitleType | undefined; year?: number | undefined }): Promise<ResolvedTitle> {
  if (input.imdbId) return { details: await getTitle(input.imdbId, input.type), isCertain: true, others: [] };
  if (!input.title) throw new UserError('Pass a title or an imdb_id.');
  const match = pickMatch(input.title, await searchTitles(input.title, input.type), input.year);
  if (!match) throw new UserError(`No title found for "${input.title}". Try the original title or an IMDb id.`);
  return { details: await getTitle(match.title.id, match.title.type), isCertain: match.isCertain, others: match.others };
}
