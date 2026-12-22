import * as z from 'zod/v4';
import { UserError } from './http.js';
import { CERTAINTIES, isDead, judge, recommend, selectMatching } from './matching.js';
import type { OriginalLanguages } from './originalLanguage.js';
import { withOriginalLanguage } from './originalLanguage.js';
import { languageName, normalizeLanguage } from './parse/languages.js';
import { parseStream, QUALITIES, type Quality } from './parse/stream.js';
import { isEmpty, NOTHING_WANTED, type Wanted } from './preferences.js';
import type { LibraryStatus } from './stremio/account.js';
import { onlySubtitles, serves, type Addon, type AddonClient } from './stremio/addons.js';
import type { Episode, TitleDetails } from './stremio/cinemeta.js';

const LanguageCount = z.object({ code: z.string(), name: z.string(), count: z.number() });
const TitleOutput = z.object({ id: z.string(), type: z.enum(['movie', 'series']), name: z.string(), year: z.string().nullable() });
const SourceOutput = z.object({
  addon: z.string(),
  release: z.string(),
  kind: z.enum(['torrent', 'direct', 'youtube']),
  quality: z.enum(QUALITIES).nullable(),
  tags: z.array(z.string()),
  audio: z.array(z.string()).describe('Languages stated by the source'),
  likelyAudio: z.array(z.string()).describe('Deduced, not stated'),
  hasUnlistedAudio: z.boolean(),
  subtitles: z.array(z.string()),
  multi: z.boolean(),
  sizeGB: z.number().nullable(),
  seeders: z.number().nullable(),
  cached: z.boolean().nullable(),
});

export const AvailabilitySchema = z.object({
  title: TitleOutput.extend({
    isCertain: z.boolean().describe('False when other titles could be the one the user meant'),
    others: z.array(TitleOutput),
    released: z.string().nullable(),
    imdbRating: z.string().nullable(),
    seasons: z.number().nullable(),
    originalLanguage: z.string().nullable(),
  }),
  episode: z
    .object({ season: z.number(), episode: z.number(), name: z.string().nullable(), released: z.string().nullable() })
    .nullable(),
  isAvailable: z.boolean().describe('At least one source or streaming service matches the request'),
  certainty: z.enum(CERTAINTIES).nullable().describe('How sure the language of the best match is. Null when no language is wanted or found'),
  isFiltered: z.boolean().describe('A filter was applied. It never applies to services'),
  totalSources: z.number().describe('Sources found before the filters'),
  matchingSources: z.number(),
  audioLanguages: z.array(LanguageCount).describe('Stated languages, before the filters. A source may count for several'),
  sourcesWithoutLanguage: z.number().describe('Sources that state no language'),
  qualities: z.array(z.object({ quality: z.string(), count: z.number() })),
  subtitleLanguages: z.array(LanguageCount),
  recommendation: z
    .object({
      source: SourceOutput,
      certainty: z.enum(CERTAINTIES).nullable(),
      isBySubtitles: z.boolean().describe('Chosen for its subtitles: the audio is in another language'),
      reasons: z.array(z.string()),
      misses: z.array(z.string()).describe('Wishes this source does not meet. Empty when it meets them all'),
    })
    .nullable()
    .describe('Best source for the request and the saved preferences'),
  sources: z.array(SourceOutput.extend({ certainty: z.enum(CERTAINTIES).nullable() })),
  services: z.array(z.object({ addon: z.string(), name: z.string(), offer: z.string(), url: z.string() })),
  addons: z.array(z.object({ name: z.string(), streams: z.number(), problem: z.string().nullable() })),
  library: z
    .object({ inLibrary: z.boolean(), timesWatched: z.number(), lastWatched: z.string().nullable() })
    .nullable(),
  openInStremio: z.string(),
  problems: z.array(z.string()).describe('Why the answer may be incomplete: an addon that failed or could not be asked'),
  notes: z.array(z.string()),
});

export type Availability = z.infer<typeof AvailabilitySchema>;

export interface Request {
  details: TitleDetails;
  isCertain?: boolean;
  others?: Availability['title']['others'];
  season?: number | undefined;
  episode?: number | undefined;
  addons: readonly Addon[];
  /** Installed addons whose manifest could not be read */
  unreadableAddons?: number;
  library?: LibraryStatus | null;
  /** Hides the sources that do not match */
  filter?: Wanted;
  /** Orders the sources and picks the recommendation, without hiding anything */
  preferences?: Wanted;
  limit: number;
  withSubtitles?: boolean;
}

export interface Services {
  client: AddonClient;
  originals: OriginalLanguages;
}

const MAX_SERVICES = 30;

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

export const isFuture = (date: string | null): boolean => Boolean(date && Date.parse(date) > Date.now());

function episodeNotes(request: Request, episode: Episode | null): string[] {
  const { details, season, episode: wantedEpisode } = request;
  const notes: string[] = [];
  if (episode) {
    if (season === undefined || wantedEpisode === undefined) {
      notes.push(`Only S${episode.season}E${episode.episode} was checked. Use check_season for a whole season.`);
    }
    const isListed = details.episodes.some((e) => e.season === episode.season && e.episode === episode.episode);
    if (details.episodes.length > 0 && !isListed) notes.push('This episode is not listed in the Stremio catalog.');
  }
  const released = episode ? episode.released : details.released;
  if (released && isFuture(released)) {
    notes.push(`Not released yet (${released.slice(0, 10)}): sources found before that date are often fake.`);
  }
  return notes;
}

/** Subtitle addons stay useful when only one stream addon is asked. */
export function selectAddons(addons: readonly Addon[], name?: string): readonly Addon[] {
  if (!name) return addons;
  const wanted = name.toLowerCase();
  const selected = addons.filter((addon) => addon.manifest.name.toLowerCase().includes(wanted));
  if (selected.length > 0) return [...selected, ...addons.filter((addon) => !selected.includes(addon)).map(onlySubtitles)];
  throw new UserError(`No installed addon is named "${name}". Installed: ${addons.map((a) => a.manifest.name).join(', ')}.`);
}

/** The request comes first; the saved preferences fill in what it does not say. */
export function mergeWanted(filter: Wanted, preferences: Wanted): Wanted {
  const saysLanguage = filter.languages.length > 0 || filter.subtitles.length > 0;
  return {
    languages: saysLanguage ? filter.languages : preferences.languages,
    subtitles: saysLanguage ? filter.subtitles : preferences.subtitles,
    minQuality: filter.minQuality ?? preferences.minQuality,
    maxSizeGB: filter.maxSizeGB ?? preferences.maxSizeGB,
  };
}

async function askAddons(request: Request, client: AddonClient, videoId: string) {
  const { type } = request.details;
  const streamAddons = request.addons.filter((addon) => serves(addon, 'stream', type, videoId));
  const subtitleAddons = request.withSubtitles === false ? [] : request.addons.filter((addon) => serves(addon, 'subtitles', type, videoId));

  const [answers, subtitles] = await Promise.all([
    Promise.all(
      streamAddons.map(async (addon) => {
        const { items, error } = await client.streams(addon, type, videoId);
        const parsed = items.flatMap((raw) => parseStream(addon.manifest.name, raw, addon.transportUrl) ?? []);
        const notice = parsed.find((p) => p.type === 'notice')?.text ?? null;
        // A "rate limited" message must not be served again from the cache.
        if (notice) client.forgetStreams(addon, type, videoId);
        return {
          name: addon.manifest.name,
          sources: parsed.flatMap((p) => (p.type === 'source' ? p.source : [])),
          services: parsed.flatMap((p) => (p.type === 'service' ? p.service : [])),
          problem: error ?? notice,
        };
      }),
    ),
    Promise.all(subtitleAddons.map((addon) => client.subtitleLanguages(addon, type, videoId))),
  ]);
  return { answers, subtitles };
}

export async function checkAvailability(request: Request, { client, originals }: Services): Promise<Availability> {
  const { details, filter = NOTHING_WANTED, preferences = NOTHING_WANTED } = request;
  const episode = chooseEpisode(details, request.season, request.episode);
  const videoId = episode ? `${details.id}:${episode.season}:${episode.episode}` : details.id;

  const [{ answers, subtitles }] = await Promise.all([askAddons(request, client, videoId), originals.load([details.id])]);
  const original = originals.of(details);
  const sources = answers.flatMap((a) => a.sources).map((source) => withOriginalLanguage(source, original));
  const services = answers.flatMap((a) => a.services);
  const subtitleCodes = subtitles.flatMap((r) => r.items).flatMap((lang) => normalizeLanguage(lang) ?? []);
  const addonSubtitles = [...new Set(subtitleCodes)];

  const isFiltered = !isEmpty(filter);
  const matching = selectMatching(sources, filter, addonSubtitles);
  // What the request asks for comes before the preferences.
  const candidates = matching.length > 0 ? sources.filter((s) => judge(s, filter, addonSubtitles).misses.length === 0) : sources;
  const best = recommend(candidates, mergeWanted(filter, preferences), addonSubtitles);
  const qualityCounts = new Map(countBy(sources.map((s) => s.quality ?? 'unknown')));

  const notes = episodeNotes(request, episode);
  if (matching.length > 0 && matching.every(isDead)) notes.push('All the matching sources are torrents without seeders: they may not play.');
  const failedSubtitles = subtitles.filter((r) => r.error).map((r) => `${r.addon} (${r.error})`);
  const problems = [
    ...(answers.length === 0 ? ['no installed addon provides streams for this title'] : []),
    ...answers.flatMap((a) => (a.problem ? `${a.name}: ${a.problem}` : [])),
    ...(failedSubtitles.length > 0 ? [`subtitles could not be read from ${failedSubtitles.join(', ')}`] : []),
    ...(request.unreadableAddons ? [`${request.unreadableAddons} installed addon(s) could not be read`] : []),
  ];
  if (isFiltered && services.length > 0) notes.push('Streaming services do not state their languages or quality, so the filters do not apply to them.');

  return {
    title: {
      id: details.id,
      type: details.type,
      name: details.name,
      year: details.year,
      isCertain: request.isCertain ?? true,
      others: request.others ?? [],
      released: details.released,
      imdbRating: details.imdbRating,
      seasons: details.type === 'series' ? new Set(details.episodes.map((e) => e.season).filter((s) => s > 0)).size : null,
      originalLanguage: original,
    },
    episode,
    isAvailable: matching.length > 0 || services.length > 0,
    certainty: matching[0]?.certainty ?? null,
    isFiltered,
    totalSources: sources.length,
    matchingSources: matching.length,
    audioLanguages: countLanguages(sources.flatMap((s) => s.audio)),
    sourcesWithoutLanguage: sources.filter((s) => s.audio.length === 0).length,
    qualities: [...[...QUALITIES].reverse(), 'unknown' as Quality].flatMap((quality) => {
      const count = qualityCounts.get(quality);
      return count ? [{ quality, count }] : [];
    }),
    subtitleLanguages: countLanguages(subtitleCodes),
    recommendation: best && { source: best.source, certainty: best.certainty, isBySubtitles: best.isBySubtitles, reasons: best.reasons, misses: best.misses },
    sources: matching.slice(0, request.limit),
    services: services.slice(0, MAX_SERVICES),
    addons: answers.map((a) => ({ name: a.name, streams: a.sources.length + a.services.length, problem: a.problem })),
    library: request.library ?? null,
    openInStremio: `stremio:///detail/${details.type}/${details.id}/${videoId}`,
    problems,
    notes,
  };
}
