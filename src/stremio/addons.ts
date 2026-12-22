import * as z from 'zod/v4';
import { fetchJson, HttpError, UserError } from '../http.js';
import { cleanText, type RawStream } from '../parse/stream.js';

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

export function isSupported(addon: Addon): boolean {
  return MANIFEST_PATH.test(addon.transportUrl);
}

/** Same rule as Stremio: a resource may override the types and prefixes of the manifest. */
export function serves(addon: Addon, resource: string, type: TitleType, id: string): boolean {
  if (!isSupported(addon)) return false;
  const { manifest } = addon;
  const declared = manifest.resources.find((r) => (typeof r === 'string' ? r : r.name) === resource);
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

async function query<T>(addon: Addon, url: string, parse: (json: unknown) => T[]): Promise<AddonResult<T>> {
  const name = addon.manifest.name;
  try {
    return { addon: name, items: parse(await fetchJson(url, { timeoutMs: ADDON_TIMEOUT_MS })), error: null };
  } catch (error) {
    return { addon: name, items: [], error: describeFailure(addon, error) };
  }
}

export function fetchStreams(addon: Addon, type: TitleType, id: string): Promise<AddonResult<RawStream>> {
  return query(addon, resourceUrl(addon, 'stream', type, id), (json) => StreamsSchema.parse(json).streams);
}

export function fetchSubtitleLanguages(addon: Addon, type: TitleType, id: string): Promise<AddonResult<string>> {
  return query(addon, resourceUrl(addon, 'subtitles', type, id), (json) =>
    SubtitlesSchema.parse(json).subtitles.flatMap((subtitle) => subtitle.lang ?? []),
  );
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
