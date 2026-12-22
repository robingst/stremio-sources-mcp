import { setTimeout as sleep } from 'node:timers/promises';
import * as z from 'zod/v4';
import { fetchJson, HttpError, UserError } from '../http.js';
import { cleanText, parseStream, type RawStream } from '../parse/stream.js';

export type TitleType = 'movie' | 'series';

const ManifestSchema = z.object({
  id: z.string(),
  name: z.string().transform((name) => cleanText(name, 60)),
  version: z.string().nullish(),
  resources: z
    .array(
      z.union([
        z.string(),
        z.object({ name: z.string(), types: z.array(z.string()).nullish(), idPrefixes: z.array(z.string()).nullish() }),
      ]),
    )
    .default([]),
  types: z.array(z.string()).nullish(),
  idPrefixes: z.array(z.string()).nullish(),
});

const AddonSchema = z.object({ transportUrl: z.string(), manifest: ManifestSchema });
export type Addon = z.infer<typeof AddonSchema>;

/** One malformed addon must not hide the others. */
export const AddonListSchema = z.object({
  addons: z.array(z.unknown()),
}).transform(({ addons: items }) => {
  const addons = items.flatMap((item) => AddonSchema.safeParse(item).data ?? []);
  return { addons, unreadable: items.length - addons.length };
});
export type AddonList = z.infer<typeof AddonListSchema>;

const nullish = <T extends z.ZodType>(schema: T) => schema.nullish().catch(null);
const RawStreamSchema: z.ZodType<RawStream> = z.object({
  name: nullish(z.string()),
  title: nullish(z.string()),
  description: nullish(z.string()),
  url: nullish(z.string()),
  ytId: nullish(z.string()),
  infoHash: nullish(z.string()),
  externalUrl: nullish(z.string()),
  behaviorHints: nullish(
    z.object({ filename: nullish(z.string()), videoSize: nullish(z.number()), bingeGroup: nullish(z.string()) }),
  ),
});
/** Keeps the readable items of a list; a missing list is an error, not an empty answer. */
const tolerantList = <T extends z.ZodType>(item: T) =>
  z.array(z.unknown()).nullable().transform((items) => (items ?? []).flatMap((value): z.output<T>[] => {
    const parsed = item.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  }));
const StreamsSchema = z.object({ streams: tolerantList(RawStreamSchema) });
const SubtitlesSchema = z.object({ subtitles: tolerantList(z.object({ lang: nullish(z.string()) })) });

const MANIFEST_PATH = /\/manifest\.json(?=$|\?)/;
const LOCAL_HOST = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/])/i;
const ADDON_TIMEOUT_MS = 20_000;

export type AddonResult<T> = { addon: string; items: T[]; error: string | null };

type Resource = Addon['manifest']['resources'][number];
export const resourceName = (resource: Resource): string => (typeof resource === 'string' ? resource : resource.name);

export function onlySubtitles(addon: Addon): Addon {
  const resources = addon.manifest.resources.filter((resource) => resourceName(resource) === 'subtitles');
  return { ...addon, manifest: { ...addon.manifest, resources } };
}

export function isSupported(addon: Addon): boolean {
  return MANIFEST_PATH.test(addon.transportUrl);
}

/** Same rule as Stremio: a resource may override the types and prefixes of the manifest. */
export function serves(addon: Addon, resource: string, type: TitleType, id: string): boolean {
  if (!isSupported(addon)) return false;
  const { manifest } = addon;
  const declared = manifest.resources.find((r) => resourceName(r) === resource);
  if (!declared) return false;
  const own = typeof declared === 'string' ? null : declared;
  const types = own?.types ?? manifest.types ?? [];
  const prefixes = own?.idPrefixes ?? manifest.idPrefixes ?? [];
  return types.includes(type) && (prefixes.length === 0 || prefixes.some((prefix) => id.startsWith(prefix)));
}

function resourceUrl(addon: Addon, resource: string, type: TitleType, id: string): string {
  return addon.transportUrl.replace(MANIFEST_PATH, () => `/${resource}/${type}/${encodeURIComponent(id)}.json`);
}

function describeFailure(addon: Addon, error: unknown): string {
  if (error instanceof HttpError) {
    if (error.reason === 'unreachable' && LOCAL_HOST.test(addon.transportUrl)) return 'the Stremio app is not running';
    return error.message;
  }
  return 'unreadable response';
}

const CACHE_LIFETIME_MS = 10 * 60_000;
const MAX_CACHED_ANSWERS = 300;
const MAX_PARALLEL_PER_ADDON = 3;
const MAX_FAILURES = 3;
const FAILURE_PAUSE_MS = 60_000;
/** An answer that comes later is kept for the next question. */
const PATIENCE_MS = 6000;

interface AddonState {
  running: number;
  /** Called with false when the addon gets paused: no need to wait any more */
  waiting: Array<(hasSlot: boolean) => void>;
  failures: number;
  lastFailure: number;
}

interface Running {
  items: Promise<unknown[]>;
  /** One late or failed request counts once, however many callers wait for it */
  isCounted: boolean;
}

/** True when asking again right away would only make things worse. */
const isOverload = (error: unknown) =>
  error instanceof HttpError &&
  (error.reason === 'timeout' || error.reason === 'unreachable' || error.status === 429 || (error.status ?? 0) >= 500);

/**
 * Asks addons politely: a few requests at a time for each one, answers kept
 * for ten minutes, and a pause for an addon that is failing or too slow.
 */
export class AddonClient {
  private readonly cache = new Map<string, { at: number; items: unknown[] }>();
  private readonly states = new Map<string, AddonState>();
  private readonly running = new Map<string, Running>();

  constructor(private readonly patienceMs = PATIENCE_MS) {}

  streams(addon: Addon, type: TitleType, id: string): Promise<AddonResult<RawStream>> {
    return this.query(addon, resourceUrl(addon, 'stream', type, id), (json) => StreamsSchema.parse(json).streams, (items) =>
      // A "rate limited" message served as a stream must not be served again.
      !items.some((raw) => parseStream(addon.manifest.name, raw, addon.transportUrl)?.type === 'notice'),
    );
  }

  subtitleLanguages(addon: Addon, type: TitleType, id: string): Promise<AddonResult<string>> {
    return this.query(addon, resourceUrl(addon, 'subtitles', type, id), (json) =>
      SubtitlesSchema.parse(json).subtitles.flatMap((subtitle) => subtitle.lang ?? []),
    );
  }

  private async query<T>(
    addon: Addon,
    url: string,
    parse: (json: unknown) => T[],
    isWorthKeeping: (items: T[]) => boolean = () => true,
  ): Promise<AddonResult<T>> {
    const name = addon.manifest.name;
    const cached = this.cache.get(url);
    if (cached && Date.now() - cached.at < CACHE_LIFETIME_MS) return { addon: name, items: cached.items as T[], error: null };

    const state = this.stateOf(addon);
    const paused = { addon: name, items: [], error: 'failing or too slow, not asked for a minute' };
    let running = this.running.get(url);
    if (!running) {
      if (this.isPaused(state) || !(await this.enter(state))) return paused;
      // The same question may have been asked while waiting for a slot.
      const twin = this.running.get(url);
      if (twin) this.leave(state);
      running = twin ?? this.start(state, url, parse, isWorthKeeping);
    }

    const timer = new AbortController();
    const tooLate = Symbol('too late');
    try {
      const items = await Promise.race([running.items, sleep(this.patienceMs, tooLate, { signal: timer.signal })]);
      if (items !== tooLate) {
        state.failures = 0;
        return { addon: name, items: items as T[], error: null };
      }
      this.countFailure(state, running);
      return { addon: name, items: [], error: `no answer after ${Math.round(this.patienceMs / 1000)} s, ask again in a moment` };
    } catch (error) {
      if (isOverload(error)) this.countFailure(state, running);
      return { addon: name, items: [], error: describeFailure(addon, error) };
    } finally {
      timer.abort();
    }
  }

  /** Runs to its end even when nobody waits any more, and keeps its slot until then. */
  private start<T>(state: AddonState, url: string, parse: (json: unknown) => T[], isWorthKeeping: (items: T[]) => boolean): Running {
    const items = fetchJson(url, { timeoutMs: ADDON_TIMEOUT_MS })
      .then((json) => {
        const parsed = parse(json);
        if (isWorthKeeping(parsed)) this.remember(url, parsed);
        return parsed;
      })
      .finally(() => {
        this.running.delete(url);
        this.leave(state);
      });
    // A failure after the deadline has no reader left.
    items.catch(() => undefined);
    const running = { items, isCounted: false };
    this.running.set(url, running);
    return running;
  }

  private isPaused(state: AddonState): boolean {
    return state.failures >= MAX_FAILURES && Date.now() - state.lastFailure < FAILURE_PAUSE_MS;
  }

  private countFailure(state: AddonState, running: Running): void {
    if (running.isCounted) return;
    running.isCounted = true;
    state.failures += 1;
    state.lastFailure = Date.now();
    if (this.isPaused(state)) state.waiting.splice(0).forEach((resume) => resume(false));
  }

  private stateOf(addon: Addon): AddonState {
    const known = this.states.get(addon.transportUrl);
    if (known) return known;
    const state: AddonState = { running: 0, waiting: [], failures: 0, lastFailure: 0 };
    this.states.set(addon.transportUrl, state);
    return state;
  }

  /** Returns false when the addon got paused in the meantime. */
  private async enter(state: AddonState): Promise<boolean> {
    if (state.running < MAX_PARALLEL_PER_ADDON) {
      state.running += 1;
      return true;
    }
    // The slot is handed over by leave(), so the count does not change.
    return new Promise<boolean>((resolve) => state.waiting.push(resolve));
  }

  private leave(state: AddonState): void {
    const next = state.waiting.shift();
    if (next) next(true);
    else state.running -= 1;
  }

  private remember(url: string, items: unknown[]): void {
    const oldest = this.cache.keys().next().value;
    if (this.cache.size >= MAX_CACHED_ANSWERS && oldest !== undefined) this.cache.delete(oldest);
    this.cache.set(url, { at: Date.now(), items });
  }
}

/** Loads the addons listed in STREMIO_ADDONS. */
export async function loadAddonsFromUrls(list: string): Promise<Addon[]> {
  const urls = list
    .split(',')
    .map((url) => url.trim().replace(/^stremio:\/\//, 'https://'))
    .filter(Boolean);
  return Promise.all(
    urls.map(async (transportUrl, index) => {
      if (!MANIFEST_PATH.test(transportUrl)) {
        throw new UserError(`STREMIO_ADDONS: entry ${index + 1} must be a URL ending with /manifest.json.`);
      }
      try {
        return { transportUrl, manifest: ManifestSchema.parse(await fetchJson(transportUrl)) };
      } catch (error) {
        const reason = error instanceof HttpError ? error.message : 'invalid manifest';
        throw new UserError(`STREMIO_ADDONS: entry ${index + 1} could not be loaded (${reason}).`);
      }
    }),
  );
}
