import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { checkAvailability, selectAddons } from '../availability.js';
import { formatAvailability, formatTitle } from '../format.js';
import { SessionExpiredError } from '../http.js';
import { loadPreferences } from '../preferences.js';
import { searchTitles } from '../stremio/cinemeta.js';
import { guarded, loadAddons, resolveTitle, text, type Context } from './context.js';
import { AddonInput, ImdbInput, readWanted, TitleInput, TypeInput, WANTED_INPUTS, YearInput } from './inputs.js';

export function registerAvailabilityTools(server: McpServer, context: Context): void {
  server.registerTool(
    'check_availability',
    {
      title: 'Check availability',
      description:
        "Checks whether one movie or one episode is available on the user's Stremio. Asks every installed addon and returns a recommended source, the next best ones with audio languages, quality, size and seeders, the subtitles and the streaming services. The saved preferences guide the recommendation; the arguments filter the list.",
      inputSchema: z.object({
        title: TitleInput,
        imdb_id: ImdbInput,
        type: TypeInput,
        year: YearInput,
        season: z.number().int().min(0).optional(),
        episode: z.number().int().min(0).optional(),
        ...WANTED_INPUTS,
        addon: AddonInput,
        limit: z.number().int().min(1).max(50).default(5).describe('Number of sources to list besides the recommended one'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async (input) => {
      const filter = readWanted(input);
      const type = input.type ?? (input.season !== undefined || input.episode !== undefined ? 'series' : undefined);
      const [{ addons, unreadable, authKey }, { details, isCertain, others }, preferences] = await Promise.all([
        loadAddons(context),
        resolveTitle({ title: input.title, imdbId: input.imdb_id, type, year: input.year }),
        loadPreferences(context.env),
      ]);
      const request = {
        details, isCertain, others, filter, preferences,
        season: input.season,
        episode: input.episode,
        addons: selectAddons(addons, input.addon),
        unreadableAddons: input.addon ? 0 : unreadable,
        limit: input.limit,
      };
      const [result, library] = await Promise.all([
        checkAvailability(request, context),
        // The library is a bonus: its failure must not hide the sources.
        authKey ? context.account.libraryStatus(authKey, details.id).catch((error: unknown) => {
          if (!(error instanceof SessionExpiredError)) return null;
          context.addonList = null;
          throw error;
        }) : null,
      ]);
      return text(formatAvailability({ ...result, library }));
    }),
  );

  server.registerTool(
    'search_titles',
    {
      title: 'Search titles',
      description: 'Searches movies and series by name and returns their IMDb ids. Useful when several titles share a name.',
      inputSchema: z.object({ query: z.string().trim().min(1).max(200), type: TypeInput }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async ({ query, type }) => {
      const titles = await searchTitles(query, type);
      if (titles.length === 0) return text(`No title found for "${query}".`);
      const perType = (['movie', 'series'] as const).flatMap((t) => titles.filter((title) => title.type === t).slice(0, 10));
      return text(perType.map((title) => `- ${formatTitle(title)}`).join('\n'));
    }),
  );
}
