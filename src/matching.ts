import { languageName, matchesLanguage } from './parse/languages.js';
import type { Quality, Source } from './parse/stream.js';
import type { Wanted } from './preferences.js';

/**
 * stated: the source says so.
 * likely: guessed by the addon, or deduced from the original language.
 * possible: "MULTI" without a list, or a regional variant that is not named.
 */
export const CERTAINTIES = ['stated', 'likely', 'possible'] as const;
export type Certainty = (typeof CERTAINTIES)[number];

export interface Judgement {
  /** Null when no language is wanted, or when the source has none of them */
  certainty: Certainty | null;
  /** Lower is better */
  languageRank: number;
  misses: string[];
  missWeight: number;
  /** GB over the limit */
  excessGB: number;
  isBySubtitles: boolean;
  reasons: string[];
}

export interface Recommendation<S extends Source = Source> extends Judgement {
  source: S;
}

const QUALITY_RANK: Record<Quality, number> = { cam: 0, '480p': 2, '576p': 3, '720p': 4, '1080p': 5, '1440p': 6, '2160p': 7 };
const UNKNOWN_QUALITY_RANK = 1;
const CERTAINTY_PENALTY: Record<Certainty, number> = { stated: 0, likely: 1, possible: 3 };
const MISS_WEIGHT = { language: 4, quality: 2, size: 1, unknownSize: 0.5 } as const;
/** What a plain "French" or "Portuguese" usually means. */
const DEFAULT_VARIANTS = new Set(['fr-FR', 'pt-PT', 'es-ES']);

const rank = (quality: Quality | null) => (quality ? QUALITY_RANK[quality] : UNKNOWN_QUALITY_RANK);
export const isDead = (source: Source) => source.kind === 'torrent' && source.seeders === 0 && source.cached !== true;

export function audioCertainty(source: Source, language: string): Certainty | null {
  if (source.audio.some((code) => matchesLanguage(language, code))) return 'stated';
  const parent = language.split('-')[0] ?? language;
  if (source.likelyAudio.some((code) => matchesLanguage(language, code))) return 'likely';
  const isParentKnown = parent !== language && [...source.audio, ...source.likelyAudio].includes(parent);
  if (isParentKnown) return DEFAULT_VARIANTS.has(language) ? 'likely' : 'possible';
  return source.hasUnlistedAudio ? 'possible' : null;
}

interface LanguageMatch {
  certainty: Certainty;
  rank: number;
  reason: string;
  isBySubtitles?: boolean;
}

function bestLanguage(source: Source, wanted: Wanted, addonSubtitles: readonly string[]): LanguageMatch | null {
  const audio = wanted.languages.flatMap((language, index): LanguageMatch[] => {
    const certainty = audioCertainty(source, language);
    if (!certainty) return [];
    const parent = language.split('-')[0] ?? language;
    const isVariantUnknown = certainty !== 'stated' && parent !== language && source.audio.includes(parent);
    const reason =
      certainty === 'stated'
        ? `${languageName(language)} audio`
        : isVariantUnknown
          ? `${languageName(parent)} audio (regional variant not stated)`
          : `${languageName(language)} audio (${certainty}, not stated)`;
    return [{ certainty, rank: index * 2 + CERTAINTY_PENALTY[certainty], reason }];
  });
  const subtitles = wanted.subtitles.flatMap((language, index): LanguageMatch[] => {
    const isInSource = source.subtitles.some((code) => matchesLanguage(language, code));
    if (!isInSource && !addonSubtitles.some((code) => matchesLanguage(language, code))) return [];
    // A subtitle file from another addon may be out of sync.
    const certainty = isInSource ? 'stated' : 'likely';
    const origin = isInSource ? '' : ' from a subtitle addon';
    const position = (wanted.languages.length + index) * 2;
    return [{ certainty, rank: position + CERTAINTY_PENALTY[certainty], reason: `${languageName(language)} subtitles${origin}`, isBySubtitles: true }];
  });
  return [...audio, ...subtitles].sort((a, b) => a.rank - b.rank)[0] ?? null;
}

export function judge(source: Source, wanted: Wanted, addonSubtitles: readonly string[] = []): Judgement {
  const wantsLanguage = wanted.languages.length > 0 || wanted.subtitles.length > 0;
  const language = wantsLanguage ? bestLanguage(source, wanted, addonSubtitles) : null;
  const misses: string[] = [];
  let missWeight = 0;
  let excessGB = 0;

  if (wantsLanguage && !language) {
    misses.push('not in a wanted language');
    missWeight += MISS_WEIGHT.language;
  }
  if (wanted.minQuality && (!source.quality || rank(source.quality) < rank(wanted.minQuality))) {
    misses.push(source.quality ? `only ${source.quality}` : 'quality not stated');
    missWeight += MISS_WEIGHT.quality;
  }
  if (wanted.maxSizeGB && source.sizeGB === null) {
    misses.push('size not stated');
    missWeight += MISS_WEIGHT.unknownSize;
  }
  if (wanted.maxSizeGB && source.sizeGB !== null && source.sizeGB > wanted.maxSizeGB) {
    misses.push(`${source.sizeGB} GB, over the ${wanted.maxSizeGB} GB limit`);
    missWeight += MISS_WEIGHT.size;
    excessGB = source.sizeGB - wanted.maxSizeGB;
  }

  const reasons = [
    language?.reason,
    source.quality,
    wanted.maxSizeGB && source.sizeGB !== null && source.sizeGB <= wanted.maxSizeGB ? `${source.sizeGB} GB` : null,
    source.cached === true ? 'ready to play' : null,
  ].filter((reason): reason is string => Boolean(reason));

  return {
    certainty: language?.certainty ?? null,
    languageRank: language?.rank ?? 0,
    misses,
    missWeight,
    excessGB,
    isBySubtitles: language?.isBySubtitles ?? false,
    reasons,
  };
}

export function compareSources(a: Source, b: Source): number {
  return (
    Number(b.cached === true) - Number(a.cached === true) ||
    Number(isDead(a)) - Number(isDead(b)) ||
    rank(b.quality) - rank(a.quality) ||
    (b.seeders ?? -1) - (a.seeders ?? -1) ||
    (b.sizeGB ?? 0) - (a.sizeGB ?? 0)
  );
}

const certaintyOrder = (certainty: Certainty | null) => (certainty ? CERTAINTIES.indexOf(certainty) : 0);

/** Keeps the sources that meet the request, the certain ones first. */
export function selectMatching(sources: readonly Source[], wanted: Wanted, addonSubtitles: readonly string[] = []): Array<Source & { certainty: Certainty | null }> {
  return sources
    .map((source) => ({ source, verdict: judge(source, wanted, addonSubtitles) }))
    .filter(({ verdict }) => verdict.misses.length === 0)
    .sort((a, b) => certaintyOrder(a.verdict.certainty) - certaintyOrder(b.verdict.certainty) || compareSources(a.source, b.source))
    .map(({ source, verdict }) => ({ ...source, certainty: verdict.certainty }));
}

/** The best source for the user, even when it does not meet every wish: `misses` then says why. */
export function recommend(sources: readonly Source[], wanted: Wanted, addonSubtitles: readonly string[] = []): Recommendation | null {
  const [best] = sources
    .map((source) => ({ source, ...judge(source, wanted, addonSubtitles) }))
    .sort(
      (a, b) =>
        a.missWeight - b.missWeight ||
        Number(isDead(a.source)) - Number(isDead(b.source)) ||
        a.languageRank - b.languageRank ||
        a.excessGB - b.excessGB ||
        compareSources(a.source, b.source),
    );
  if (!best) return null;
  return isDead(best.source) ? { ...best, misses: [...best.misses, 'torrent without seeders'] } : best;
}
