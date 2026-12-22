import { setTimeout as sleep } from 'node:timers/promises';
import * as z from 'zod/v4';
import { readConfig, writeConfig } from './config.js';
import { fetchJson } from './http.js';
import type { Source } from './parse/stream.js';
import { matchesLanguage } from './parse/languages.js';
import type { TitleDetails } from './stremio/cinemeta.js';

const WIKIDATA_URL = 'https://query.wikidata.org/sparql';
const TIMEOUT_MS = 6000;
/** How long an answer may be held back for this detail. */
const GRACE_MS = 300;
const CACHE_FILE = 'original-languages.json';
const MAX_REMEMBERED = 2000;

const CacheSchema = z.record(z.string(), z.array(z.string()));

const ResultSchema = z.object({
  results: z.object({
    bindings: z.array(z.object({ imdb: z.object({ value: z.string() }), code: z.object({ value: z.string() }) })),
  }),
});

const COUNTRY_LANGUAGES: Record<string, string> = {
  'United States': 'en', 'United Kingdom': 'en', Australia: 'en', Ireland: 'en', 'New Zealand': 'en', Canada: 'en',
  France: 'fr', Germany: 'de', Austria: 'de', Spain: 'es', Mexico: 'es', Argentina: 'es', Colombia: 'es', Chile: 'es',
  Italy: 'it', Portugal: 'pt', Brazil: 'pt', Japan: 'ja', 'South Korea': 'ko', China: 'zh', Taiwan: 'zh',
  Russia: 'ru', Poland: 'pl', Turkey: 'tr', Thailand: 'th', Sweden: 'sv', Denmark: 'da', Norway: 'no', Finland: 'fi',
  Netherlands: 'nl', Greece: 'el', Iran: 'fa', Hungary: 'hu', Romania: 'ro',
};

/** Only answers when all the countries share one language. */
export function languageOfCountries(countries: readonly string[]): string | null {
  const languages = new Set(countries.map((country) => COUNTRY_LANGUAGES[country]));
  const [only] = languages;
  return languages.size === 1 && only ? only : null;
}

export class OriginalLanguages {
  private readonly known = new Map<string, string[]>();
  private readonly pending = new Map<string, Promise<void>>();
  private restored: Promise<void> | null = null;
  private lastSave: Promise<void> = Promise.resolve();

  constructor(private readonly env: NodeJS.ProcessEnv) {}

  /** One request for all the unknown titles. A failure only means less precise answers. */
  async load(ids: readonly string[]): Promise<void> {
    this.restored ??= this.restore();
    await this.restored;
    const wanted = [...new Set(ids)].filter((id) => /^tt\d+$/.test(id) && !this.known.has(id));
    const missing = wanted.filter((id) => !this.pending.has(id));
    if (missing.length > 0) {
      const request = this.fetch(missing).finally(() => missing.forEach((id) => this.pending.delete(id)));
      missing.forEach((id) => this.pending.set(id, request));
    }
    await Promise.all(wanted.map((id) => this.pending.get(id)));
  }

  /** Waits a moment at most: a late answer is kept for the next time. */
  async settle(loading: Promise<void>): Promise<void> {
    const timer = new AbortController();
    await Promise.race([loading, sleep(GRACE_MS, undefined, { signal: timer.signal }).catch(() => undefined)]);
    timer.abort();
  }

  private async fetch(ids: readonly string[]): Promise<void> {
    const query = `SELECT ?imdb ?code WHERE { VALUES ?imdb { ${ids.map((id) => `"${id}"`).join(' ')} } ?item wdt:P345 ?imdb; wdt:P364 ?language. ?language wdt:P218 ?code }`;
    try {
      const json = await fetchJson(`${WIKIDATA_URL}?format=json&query=${encodeURIComponent(query)}`, { timeoutMs: TIMEOUT_MS });
      const { bindings } = ResultSchema.parse(json).results;
      for (const id of ids) {
        this.known.set(id, [...new Set(bindings.filter((b) => b.imdb.value === id).map((b) => b.code.value))]);
      }
    } catch {
      // The countries of the title are used instead.
      return;
    }
    this.lastSave = this.lastSave.then(() => this.save());
    await this.lastSave;
  }

  private async restore(): Promise<void> {
    const saved = CacheSchema.safeParse(await readConfig(CACHE_FILE, this.env).catch(() => null)).data ?? {};
    for (const [id, languages] of Object.entries(saved)) this.known.set(id, languages);
  }

  /** Merges with the file, which another session may have completed. Unknown languages are asked again next time. */
  private async save(): Promise<void> {
    try {
      const saved = CacheSchema.safeParse(await readConfig(CACHE_FILE, this.env)).data ?? {};
      const found = [...this.known].filter(([, languages]) => languages.length > 0);
      const entries = [...new Map([...Object.entries(saved), ...found])].slice(-MAX_REMEMBERED);
      await writeConfig(CACHE_FILE, Object.fromEntries(entries), this.env);
    } catch (error) {
      // Only a shortcut for next time: the answer does not depend on it.
      console.error('Could not save the original languages:', error);
    }
  }

  of(details: Pick<TitleDetails, 'id' | 'countries'>): string | null {
    const languages = this.known.get(details.id) ?? [];
    const fromCountries = languageOfCountries(details.countries);
    if (languages.length === 0) return fromCountries;
    if (languages.length === 1) return languages[0] ?? null;
    return fromCountries && languages.includes(fromCountries) ? fromCountries : null;
  }
}

/** A release that names no language, or only says "MULTI", nearly always carries the original audio. */
export function withOriginalLanguage(source: Source, original: string | null): Source {
  const saysNothing = source.audio.length === 0 && source.likelyAudio.length === 0;
  if (!original || !(saysNothing || source.multi)) return source;
  const isKnown = [...source.audio, ...source.likelyAudio].some((code) => matchesLanguage(original, code));
  return isKnown ? source : { ...source, likelyAudio: [...source.likelyAudio, original] };
}
