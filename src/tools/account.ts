import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { SessionExpiredError, UserError } from '../http.js';
import { cleanText, QUALITIES } from '../parse/stream.js';
import { describeWanted, isEmpty, loadPreferences, NOTHING_WANTED, parseLanguage, savePreferences, type Wanted } from '../preferences.js';
import { isSupported, resourceName } from '../stremio/addons.js';
import { guarded, loadAddons, text, type Context } from './context.js';

export function registerAccountTools(server: McpServer, context: Context): void {
  const { account, env } = context;

  server.registerTool(
    'set_preferences',
    {
      title: 'Set preferences',
      description:
        'Saves what the user prefers to watch, on this computer, so that every check recommends the right source. Only the given fields change; call it without arguments to read the current preferences. Example: "VFF first, otherwise VOSTFR, 1080p, 15 GB at most" is languages ["VFF"], subtitles ["fr"], min_quality "1080p", max_size_gb 15.',
      inputSchema: z.object({
        languages: z.array(z.string()).max(10).optional().describe('Audio languages, the favourite first. An empty list clears them'),
        subtitles: z.array(z.string()).max(10).optional().describe('Subtitle languages accepted when the audio is in another language'),
        min_quality: z.enum(QUALITIES).nullable().optional(),
        max_size_gb: z.number().positive().nullable().optional(),
        reset: z.boolean().optional().describe('Forget everything first'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async (input) => {
      const current = await loadPreferences(env);
      const isRead = Object.values(input).every((value) => value === undefined);
      if (isRead) return text(`Current preferences: ${describeWanted(current)}.`);
      const start = input.reset ? NOTHING_WANTED : current;
      const next: Wanted = {
        languages: input.languages ? [...new Set(input.languages.map(parseLanguage))] : start.languages,
        subtitles: input.subtitles ? [...new Set(input.subtitles.map(parseLanguage))] : start.subtitles,
        minQuality: input.min_quality === undefined ? start.minQuality : input.min_quality,
        maxSizeGB: input.max_size_gb === undefined ? start.maxSizeGB : input.max_size_gb,
      };
      await savePreferences(next, env);
      return text(isEmpty(next) ? 'Preferences cleared.' : `Saved: ${describeWanted(next)}.`);
    }),
  );

  server.registerTool(
    'list_addons',
    {
      title: 'List addons',
      description: "Lists the addons installed on the user's Stremio and what each one provides.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async () => {
      const { addons, unreadable } = await loadAddons(context, { isFresh: true });
      const lines = addons.map((addon) => {
        const { name, version, resources } = addon.manifest;
        const provided = resources.map(resourceName).join(', ') || 'nothing declared';
        const status = isSupported(addon) ? '' : ' (old protocol, not queried)';
        return `- ${cleanText(`${name}${version ? ` ${version}` : ''}: ${provided}`)}${status}`;
      });
      if (unreadable > 0) lines.push(`- ${unreadable} more addon(s) could not be read`);
      return text(lines.join('\n') || 'No addon installed.');
    }),
  );

  server.registerTool(
    'stremio_connect',
    {
      title: 'Connect Stremio',
      description:
        'Connects the Stremio account with a link the user opens in their browser: no password is shared. Also tells whether an account is already connected. Never ask the user for their password.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guarded(async () => {
      const authKey = await account.authKey();
      if (authKey) {
        try {
          return text(`Connected to Stremio as ${(await account.email(authKey)) ?? 'an account without email'}.`);
        } catch (error) {
          if (!(error instanceof SessionExpiredError)) throw error;
          if (account.usesEnvironmentKey) throw new UserError('The key in STREMIO_AUTH_KEY is no longer valid. Replace it, or remove it to sign in with a link.');
          await account.forgetKey();
        }
      }
      const link = await account.startLink();
      return text(
        `Ask the user to open ${link.url} in a browser where they are signed in to Stremio and to approve the connection (code ${link.code}). Once they have, call the tool you need: the sign-in completes by itself.`,
      );
    }),
  );

  server.registerTool(
    'stremio_disconnect',
    {
      title: 'Disconnect Stremio',
      description: 'Signs out of Stremio and deletes the key saved on this computer. Only when the user asks for it.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    guarded(async () => {
      const wasConnected = await account.disconnect();
      const status = wasConnected ? 'Signed out, and the saved key was deleted.' : 'No saved key on this computer.';
      return text(account.usesEnvironmentKey ? `${status} STREMIO_AUTH_KEY is still set in the configuration.` : status);
    }),
  );
}
