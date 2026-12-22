import * as z from 'zod/v4';
import { fetchJson } from './http.js';
import type { Source } from './parse/stream.js';
import { matchesLanguage } from './parse/languages.js';
import type { TitleDetails } from './stremio/cinemeta.js';

const WIKIDATA_URL = 'https://query.wikidata.org/sparql';
const TIMEOUT_MS = 6000;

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

  /** One request for all the titles. A failure only means less precise answers. */
  async load(ids: readonly string[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => /^tt\d+$/.test(id) && !this.known.has(id));
    if (missing.length === 0) return;
    const query = `SELECT ?imdb ?code WHERE { VALUES ?imdb { ${missing.map((id) => `"${id}"`).join(' ')} } ?item wdt:P345 ?imdb; wdt:P364 ?language. ?language wdt:P218 ?code }`;
    try {
      const json = await fetchJson(`${WIKIDATA_URL}?format=json&query=${encodeURIComponent(query)}`, { timeoutMs: TIMEOUT_MS });
      const { bindings } = ResultSchema.parse(json).results;
      for (const id of missing) {
        this.known.set(id, [...new Set(bindings.filter((b) => b.imdb.value === id).map((b) => b.code.value))]);
      }
    } catch {
      // The countries of the title are used instead.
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
