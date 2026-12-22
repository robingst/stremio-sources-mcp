import * as z from 'zod/v4';
import { deleteConfig, readConfig, writeConfig } from './config.js';
import { UserError } from './http.js';
import { languageName, normalizeLanguage } from './parse/languages.js';
import { QUALITIES, type Quality } from './parse/stream.js';

const PREFERENCES_FILE = 'preferences.json';

/** What the user wants, from the request or from the saved preferences. */
export interface Wanted {
  /** Audio languages, the favourite first */
  languages: string[];
  /** Subtitle languages accepted when the audio is in another language */
  subtitles: string[];
  minQuality: Quality | null;
  maxSizeGB: number | null;
}

export const NOTHING_WANTED: Wanted = { languages: [], subtitles: [], minQuality: null, maxSizeGB: null };

const PreferencesSchema = z.object({
  languages: z.array(z.string()).catch([]),
  subtitles: z.array(z.string()).catch([]),
  minQuality: z.enum(QUALITIES).nullable().catch(null),
  maxSizeGB: z.number().positive().nullable().catch(null),
});

export function isEmpty(wanted: Wanted): boolean {
  return wanted.languages.length === 0 && wanted.subtitles.length === 0 && !wanted.minQuality && !wanted.maxSizeGB;
}

export function parseLanguage(input: string): string {
  const code = normalizeLanguage(input);
  if (code) return code;
  throw new UserError(`Unknown language "${input}". Use a code such as "fr", "en" or "pt-BR".`);
}

export async function loadPreferences(env: NodeJS.ProcessEnv): Promise<Wanted> {
  return PreferencesSchema.safeParse(await readConfig(PREFERENCES_FILE, env)).data ?? NOTHING_WANTED;
}

export async function savePreferences(preferences: Wanted, env: NodeJS.ProcessEnv): Promise<void> {
  if (isEmpty(preferences)) await deleteConfig(PREFERENCES_FILE, env);
  else await writeConfig(PREFERENCES_FILE, preferences, env);
}

export function describeWanted(wanted: Wanted): string {
  const parts = [
    wanted.languages.length > 0 ? `audio ${wanted.languages.map(languageName).join(', then ')}` : null,
    wanted.subtitles.length > 0 ? `${wanted.languages.length > 0 ? 'otherwise ' : ''}subtitles in ${wanted.subtitles.map(languageName).join(' or ')}` : null,
    wanted.minQuality ? `${wanted.minQuality} or better` : null,
    wanted.maxSizeGB ? `${wanted.maxSizeGB} GB at most` : null,
  ];
  return parts.filter(Boolean).join(', ') || 'no preference';
}
