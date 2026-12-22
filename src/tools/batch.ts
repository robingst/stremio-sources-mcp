import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { mergeWanted, selectAddons } from '../availability.js';
import { checkMany, emptyRow, mapLimit, TableSchema, type BatchItem, type Row } from '../batch.js';
import { formatTable, formatTitle } from '../format.js';
import { HttpError, UserError } from '../http.js';
import { nextToWatch, pickCandidates } from '../library.js';
import { describeWanted, isEmpty, loadPreferences } from '../preferences.js';
import { getTitle } from '../stremio/cinemeta.js';
import { errorMessage, guarded, loadAddons, resolveTitle, text, type Context } from './context.js';
import { AddonInput, ImdbInput, readWanted, TitleInput, TypeInput, WANTED_INPUTS, YearInput } from './inputs.js';

const MAX_TITLES = 15;
const MAX_EPISODES = 30;
const MAX_LIBRARY_CANDIDATES = 40;
const PARALLEL_LOOKUPS = 5;

const TABLE_TOOL = {
  outputSchema: TableSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
} as const;

/** What the rows are judged on: the arguments, completed by the saved preferences. */
async function prepare(context: Context, input: Parameters<typeof readWanted>[0] & { addon?: string | undefined }) {
  const requested = readWanted(input);
  const [{ addons, unreadable, authKey }, preferences] = await Promise.all([loadAddons(context), loadPreferences(context.env)]);
  const wanted = mergeWanted(requested, preferences);
  return {
    authKey,
    wanted,
    base: { addons: selectAddons(addons, input.addon), unreadableAddons: input.addon ? 0 : unreadable, preferences: wanted, withSubtitles: wanted.subtitles.length > 0 },
  };
}

function answer(intro: string, rows: Row[], notes: string[]) {
  return { ...text(formatTable(intro, rows, notes)), structuredContent: { rows, notes } };
}

const criteria = (wanted: Parameters<typeof describeWanted>[0]) => (isEmpty(wanted) ? 'Any source counts.' : `Looking for: ${describeWanted(wanted)}.`);

/** "Dune (2021)" or "tt1160419" */
export function parseTitleLine(line: string): { title?: string; imdbId?: string; year?: number } {
  const value = line.trim();
  if (/^tt\d+$/.test(value)) return { imdbId: value };
  const [, title, year] = /^(.+?)\s*\(((?:18|19|20)\d{2})\)$/.exec(value) ?? [];
  return title && year ? { title, year: Number(year) } : { title: value };
}

export function registerBatchTools(server: McpServer, context: Context): void {
  server.registerTool(
    'check_season',
    {
      ...TABLE_TOOL,
      title: 'Check a season',
      description: `Checks every episode of a season on the user's Stremio and returns one row per episode with the best source. Use it for "is season 2 complete in French?". ${MAX_EPISODES} episodes at most per call.`,
      inputSchema: z.object({
        title: TitleInput,
        imdb_id: ImdbInput,
        year: YearInput,
        season: z.number().int().min(0),
        from_episode: z.number().int().min(1).default(1).describe('To continue a long season'),
        ...WANTED_INPUTS,
        addon: AddonInput,
      }),
    },
    guarded(async (input) => {
      const { base, wanted } = await prepare(context, input);
      const { details, isCertain, others } = await resolveTitle({ title: input.title, imdbId: input.imdb_id, year: input.year, type: 'series' });
      const season = details.episodes.filter((e) => e.season === input.season).sort((a, b) => a.episode - b.episode);
      if (season.length === 0) {
        const known = [...new Set(details.episodes.map((e) => e.season))].sort((a, b) => a - b);
        throw new UserError(`${formatTitle(details)} has no season ${input.season} in the Stremio catalog. Known seasons: ${known.join(', ') || 'none'}.`);
      }
      const remaining = season.filter((e) => e.episode >= input.from_episode);
      const checked = remaining.slice(0, MAX_EPISODES);
      const items = checked.map((e): BatchItem => ({
        ...base, details, season: e.season, episode: e.episode, label: `S${e.season}E${e.episode}${e.name ? ` ${e.name}` : ''}`,
      }));
      const notes: string[] = [];
      if (!isCertain) notes.push(`Check that this is the right series.${others.length > 0 ? ` Other candidates: ${others.map(formatTitle).join('; ')}.` : ''}`);
      const next = remaining[MAX_EPISODES];
      if (next) notes.push(`${remaining.length - MAX_EPISODES} more episode(s): call again with from_episode ${next.episode}.`);
      return answer(`${formatTitle(details)}, season ${input.season}. ${criteria(wanted)}`, await checkMany(items, context), notes);
    }),
  );

  server.registerTool(
    'compare_titles',
    {
      ...TABLE_TOOL,
      title: 'Compare titles',
      description: `Checks up to ${MAX_TITLES} movies or series at once on the user's Stremio and returns one row per title. Use it for "which of these can I watch in French?". Series are judged on their first episode.`,
      inputSchema: z.object({
        titles: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_TITLES).describe('Titles, best with the year: "Dune (2021)". IMDb ids are accepted'),
        ...WANTED_INPUTS,
        addon: AddonInput,
      }),
    },
    guarded(async (input) => {
      const { base, wanted } = await prepare(context, input);
      const found = await mapLimit(input.titles, PARALLEL_LOOKUPS, async (line): Promise<BatchItem | Row> => {
        try {
          const { details, isCertain, others } = await resolveTitle(parseTitleLine(line));
          const label = `${details.name} (${details.year ?? 'no date'})${details.type === 'series' ? ' S1E1' : ''}`;
          return { ...base, details, isCertain, others, label, ...(details.type === 'series' ? { season: 1, episode: 1 } : {}) };
        } catch (error) {
          return emptyRow(line, error instanceof HttpError ? 'unknown' : 'title not found', errorMessage(error));
        }
      });
      const checked = await checkMany(found.filter((item) => 'details' in item), context);
      const queue = [...checked];
      const rows = found.map((item) => ('details' in item ? (queue.shift() as Row) : item));
      return answer(criteria(wanted), rows, []);
    }),
  );

  server.registerTool(
    'what_to_watch',
    {
      ...TABLE_TOOL,
      title: 'What to watch',
      description:
        "Suggests what to watch now from the user's own Stremio library: titles in progress and titles saved but never watched, with their availability. For a series, checks the episode to watch next. Use it for \"what can I watch tonight?\".",
      inputSchema: z.object({
        type: TypeInput,
        shelf: z.enum(['in progress', 'not started']).optional().describe('Leave out for both'),
        max_minutes: z.number().int().positive().optional().describe('Time available. For a title in progress, the time left counts'),
        genre: z.string().trim().min(1).optional().describe('In English, such as "Comedy" or "Thriller"'),
        limit: z.number().int().min(1).max(15).default(8),
        ...WANTED_INPUTS,
      }),
    },
    guarded(async (input) => {
      const { base, wanted, authKey } = await prepare(context, input);
      if (!authKey) throw new UserError('This needs a Stremio account. Call stremio_connect first.');
      const candidates = pickCandidates(await context.account.library(authKey, 'all'), { type: input.type, shelf: input.shelf });
      if (candidates.length === 0) return answer('Nothing in progress and nothing left to watch in the library.', [], []);

      let unknownRuntimes = 0;
      let unreadableTitles = 0;
      const detailed = await mapLimit(candidates.slice(0, MAX_LIBRARY_CANDIDATES), PARALLEL_LOOKUPS, async (candidate) => {
        // A title that left the catalog must not break the list.
        const details = await getTitle(candidate.id, candidate.type).catch(() => {
          unreadableTitles += 1;
          return null;
        });
        const next = details && nextToWatch(candidate, details);
        if (!details || !next) return null;
        if (input.genre && !details.genres.some((genre) => genre.toLowerCase().includes(input.genre?.toLowerCase() ?? ''))) return null;
        if (input.max_minutes && next.minutes === null) unknownRuntimes += 1;
        if (input.max_minutes && (next.minutes === null || next.minutes > input.max_minutes)) return null;
        const episode = next.season === undefined ? '' : ` S${next.season}E${next.episode}`;
        const label = `${details.name} (${details.year ?? 'no date'})${episode}: ${next.hint}${next.minutes ? `, ${next.minutes} min` : ''}`;
        return { ...base, details, season: next.season, episode: next.episode, label } satisfies BatchItem;
      });
      const items = detailed.filter((item) => item !== null);
      const notes: string[] = [];
      if (unknownRuntimes > 0) notes.push(`${unknownRuntimes} title(s) left out because their duration is unknown.`);
      if (unreadableTitles > 0) notes.push(`${unreadableTitles} title(s) could not be read from the Stremio catalog.`);
      if (candidates.length > MAX_LIBRARY_CANDIDATES) {
        notes.push(`Only the ${MAX_LIBRARY_CANDIDATES} most recent of ${candidates.length} titles were considered. Use type or shelf to reach the others.`);
      }
      if (items.length > input.limit) notes.push(`${items.length - input.limit} more title(s) fit. Raise the limit to see them.`);
      const rows = await checkMany(items.slice(0, input.limit), context);
      return answer(rows.length > 0 ? `From the library, most recent first. ${criteria(wanted)}` : 'No title fits among those considered.', rows, notes);
    }),
  );
}
