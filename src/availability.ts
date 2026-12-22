import * as z from 'zod/v4';
import { UserError } from './http.js';
import { languageName, matchesLanguage, normalizeLanguage } from './parse/languages.js';
import { parseStream, QUALITIES, type Quality, type Source } from './parse/stream.js';
import type { LibraryStatus } from './stremio/account.js';
import { fetchStreams, fetchSubtitleLanguages, serves, type Addon } from './stremio/addons.js';
import type { Episode, TitleDetails } from './stremio/cinemeta.js';

const LanguageCount = z.object({ code: z.string(), name: z.string(), count: z.number() });
const TitleOutput = z.object({ id: z.string(), type: z.enum(['movie', 'series']), name: z.string(), year: z.string().nullable() });

export const AvailabilitySchema = z.object({
  title: TitleOutput.extend({
    isCertain: z.boolean().describe('False when other titles could be the one the user meant'),
    others: z.array(TitleOutput),
    released: z.string().nullable(),
    imdbRating: z.string().nullable(),
    seasons: z.number().nullable(),
  }),
  episode: z
    .object({ season: z.number(), episode: z.number(), name: z.string().nullable(), released: z.string().nullable() })
    .nullable(),
  isAvailable: z.boolean().describe('At least one source or streaming service matches the request'),
  isFiltered: z.boolean().describe('A language or quality filter was applied. It never applies to services'),
  totalSources: z.number().describe('Sources found before the filters'),
  matchingSources: z.number(),
  audioLanguages: z.array(LanguageCount).describe('Before the filters. A source may count for several languages'),
  sourcesWithoutLanguage: z.number().describe('Sources that state no language, usually the original audio'),
  qualities: z.array(z.object({ quality: z.string(), count: z.number() })),
  subtitleLanguages: z.array(LanguageCount),
  sources: z.array(
    z.object({
      addon: z.string(),
      release: z.string(),
      kind: z.enum(['torrent', 'direct', 'youtube']),
      quality: z.enum(QUALITIES).nullable(),
      tags: z.array(z.string()),
      audio: z.array(z.string()),
      subtitles: z.array(z.string()),
      multi: z.boolean(),
      sizeGB: z.number().nullable(),
      seeders: z.number().nullable(),
      cached: z.boolean().nullable(),
    }),
  ),
  services: z.array(z.object({ addon: z.string(), name: z.string(), offer: z.string(), url: z.string() })),
  addons: z.array(z.object({ name: z.string(), streams: z.number(), problem: z.string().nullable() })),
  library: z
    .object({ inLibrary: z.boolean(), timesWatched: z.number(), lastWatched: z.string().nullable() })
    .nullable(),
  openInStremio: z.string(),
  notes: z.array(z.string()),
});

export type Availability = z.infer<typeof AvailabilitySchema>;

export interface Filters {
  language?: string | undefined;
  minQuality?: Quality | undefined;
  addon?: string | undefined;
  limit: number;
}

export interface Request {
  details: TitleDetails;
  isCertain: boolean;
  others: Availability['title']['others'];
  season?: number | undefined;
  episode?: number | undefined;
  addons: readonly Addon[];
  /** Installed addons whose manifest could not be read */
  unreadableAddons: number;
  library: LibraryStatus | null;
  filters: Filters;
}

const MAX_SERVICES = 30;

const rank = (quality: Quality | null) => (quality ? QUALITIES.indexOf(quality) : -1);

export function compareSources(a: Source, b: Source): number {
  return (
    Number(b.cached === true) - Number(a.cached === true) ||
    rank(b.quality) - rank(a.quality) ||
    (b.seeders ?? -1) - (a.seeders ?? -1) ||
    (b.sizeGB ?? 0) - (a.sizeGB ?? 0)
  );
}

export function filterSources(sources: readonly Source[], language: string | null, minQuality?: Quality): Source[] {
  return sources.filter((source) => {
    if (minQuality && rank(source.quality) < rank(minQuality)) return false;
    if (!language) return true;
    // "MULTI" alone may include the language: keep it, the output says it is not stated.
    return source.audio.some((code) => matchesLanguage(language, code)) || (source.multi && source.audio.length === 0);
  });
}

function countBy(values: readonly string[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a);
}

const countLanguages = (codes: readonly string[]) =>
  countBy(codes).map(([code, count]) => ({ code, name: languageName(code), count }));

function chooseEpisode(details: TitleDetails, season?: number, episode?: number): Episode | null {
  if (details.type === 'movie') return null;
  const wanted = { season: season ?? 1, episode: episode ?? 1 };
  const known = details.episodes.find((e) => e.season === wanted.season && e.episode === wanted.episode);
  return known ?? { ...wanted, name: null, released: null };
}

function buildNotes(request: Request, episode: Episode | null): string[] {
  const { details, season, episode: wantedEpisode } = request;
  const notes: string[] = [];
  if (details.type === 'series' && episode) {
    if (season === undefined || wantedEpisode === undefined) {
      notes.push(`Only S${episode.season}E${episode.episode} was checked. Pass season and episode to check another one.`);
    }
    const isListed = details.episodes.some((e) => e.season === episode.season && e.episode === episode.episode);
    if (details.episodes.length > 0 && !isListed) notes.push('This episode is not listed in the Stremio catalog.');
  }
  const released = episode ? episode.released : details.released;
  if (released && Date.parse(released) > Date.now()) {
    notes.push(`Not released yet (${released.slice(0, 10)}): sources found before that date are often fake.`);
  }
  return notes;
}

function selectAddons(addons: readonly Addon[], name?: string): readonly Addon[] {
  if (!name) return addons;
  const wanted = name.toLowerCase();
  const selected = addons.filter((addon) => addon.manifest.name.toLowerCase().includes(wanted));
  if (selected.length > 0) return selected;
  throw new UserError(`No installed addon is named "${name}". Installed: ${addons.map((a) => a.manifest.name).join(', ')}.`);
}

export async function checkAvailability(request: Request): Promise<Availability> {
  const { details, filters } = request;
  const language = filters.language ? normalizeLanguage(filters.language) : null;
  if (filters.language && !language) {
    throw new UserError(`Unknown language "${filters.language}". Use a code such as "fr", "en" or "pt-BR".`);
  }

  const episode = chooseEpisode(details, request.season, request.episode);
  const videoId = episode ? `${details.id}:${episode.season}:${episode.episode}` : details.id;
  const streamAddons = selectAddons(request.addons, filters.addon).filter((a) => serves(a, 'stream', details.type, videoId));
  const subtitleAddons = request.addons.filter((a) => serves(a, 'subtitles', details.type, videoId));

  const [streamResults, subtitleResults] = await Promise.all([
    Promise.all(streamAddons.map((addon) => fetchStreams(addon, details.type, videoId))),
    Promise.all(subtitleAddons.map((addon) => fetchSubtitleLanguages(addon, details.type, videoId))),
  ]);

  const answers = streamResults.map((result, index) => {
    const transportUrl = streamAddons[index]?.transportUrl ?? '';
    const parsed = result.items.flatMap((raw) => parseStream(result.addon, raw, transportUrl) ?? []);
    return {
      addon: result.addon,
      sources: parsed.flatMap((p) => (p.type === 'source' ? p.source : [])),
      services: parsed.flatMap((p) => (p.type === 'service' ? p.service : [])),
      problem: result.error ?? parsed.find((p) => p.type === 'notice')?.text ?? null,
    };
  });

  const sources = answers.flatMap((a) => a.sources);
  const services = answers.flatMap((a) => a.services);
  const matching = filterSources(sources, language, filters.minQuality).sort(compareSources);
  const failedSubtitles = subtitleResults.filter((r) => r.error).map((r) => `${r.addon} (${r.error})`);
  const isFiltered = Boolean(language || filters.minQuality);
  const qualityCounts = new Map(countBy(sources.map((s) => s.quality ?? 'unknown')));

  const notes = buildNotes(request, episode);
  if (streamAddons.length === 0) notes.push('No installed addon provides streams for this title. Install one in Stremio first.');
  if (failedSubtitles.length > 0) notes.push(`Subtitles could not be read from: ${failedSubtitles.join(', ')}.`);
  if (request.unreadableAddons > 0) notes.push(`${request.unreadableAddons} installed addon(s) could not be read and were not asked.`);
  if (isFiltered && services.length > 0) notes.push('Streaming services do not state their languages or quality, so the filters do not apply to them.');

  return {
    title: {
      id: details.id,
      type: details.type,
      name: details.name,
      year: details.year,
      isCertain: request.isCertain,
      others: request.others,
      released: details.released,
      imdbRating: details.imdbRating,
      seasons: details.type === 'series' ? new Set(details.episodes.map((e) => e.season).filter((s) => s > 0)).size : null,
    },
    episode,
    isAvailable: matching.length > 0 || services.length > 0,
    isFiltered,
    totalSources: sources.length,
    matchingSources: matching.length,
    audioLanguages: countLanguages(sources.flatMap((s) => s.audio)),
    sourcesWithoutLanguage: sources.filter((s) => s.audio.length === 0).length,
    qualities: [...QUALITIES].reverse().concat('unknown' as Quality).flatMap((quality) => {
      const count = qualityCounts.get(quality);
      return count ? [{ quality, count }] : [];
    }),
    subtitleLanguages: countLanguages(
      subtitleResults.flatMap((r) => r.items).flatMap((lang) => normalizeLanguage(lang) ?? []),
    ),
    sources: matching.slice(0, filters.limit),
    services: services.slice(0, MAX_SERVICES),
    addons: answers.map((a) => ({ name: a.addon, streams: a.sources.length + a.services.length, problem: a.problem })),
    library: request.library,
    openInStremio: `stremio:///detail/${details.type}/${details.id}/${videoId}`,
    notes,
  };
}
