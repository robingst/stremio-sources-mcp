/** Language codes are BCP 47: "fr", "fr-CA", "es-419"… */

const FLAG_LANGUAGES: Record<string, string> = {
  GB: 'en', US: 'en', AU: 'en', IE: 'en',
  FR: 'fr', QC: 'fr-CA',
  ES: 'es', MX: 'es-419', AR: 'es-419',
  PT: 'pt', BR: 'pt-BR',
  IT: 'it', DE: 'de', AT: 'de', NL: 'nl', PL: 'pl', RU: 'ru', UA: 'uk',
  JP: 'ja', KR: 'ko', CN: 'zh', TW: 'zh', HK: 'zh', IN: 'hi', TH: 'th', VN: 'vi',
  ID: 'id', MY: 'ms', PH: 'fil', TR: 'tr', GR: 'el', IL: 'he', SA: 'ar', AE: 'ar', IR: 'fa',
  SE: 'sv', NO: 'no', DK: 'da', FI: 'fi', IS: 'is',
  CZ: 'cs', SK: 'sk', HU: 'hu', RO: 'ro', BG: 'bg', HR: 'hr', RS: 'sr', SI: 'sl',
  LT: 'lt', LV: 'lv', EE: 'et',
};

const WORD_LANGUAGES: ReadonlyArray<readonly [code: string, words: string]> = [
  ['fr-CA', 'vfq|quebecois|québécois|canadian french'],
  ['fr-FR', 'vff|truefrench'],
  ['fr', 'french|français|francais|fre|fra|vfi?|vof'],
  ['en', 'english|eng|ingles|inglés|anglais'],
  ['es-419', 'latino|latin spanish|spanish latin'],
  ['es', 'spanish|castellano|español|espanol|spa|esp'],
  ['pt-BR', 'dublado|brazilian|pt-br|ptbr'],
  ['pt', 'portuguese|português|portugues|por'],
  ['it', 'italian|italiano|ita'],
  ['de', 'german|deutsch|ger'],
  ['nl', 'dutch|flemish|dut'],
  ['pl', 'polish|lektor|dubbing pl|pol'],
  ['ru', 'russian|rus'],
  ['uk', 'ukrainian|ukr'],
  ['ja', 'japanese|jpn|jap'],
  ['ko', 'korean|kor'],
  ['zh', 'chinese|mandarin|cantonese|chi'],
  ['hi', 'hindi|hin'],
  ['ta', 'tamil'],
  ['te', 'telugu'],
  ['ar', 'arabic|ara'],
  ['tr', 'turkish|türkçe|turkce|tur'],
  ['th', 'thai'],
  ['vi', 'vietnamese'],
  ['cs', 'czech|cze'],
  ['hu', 'hungarian|hun'],
  ['ro', 'romanian|rum'],
  ['el', 'greek'],
  ['he', 'hebrew'],
  ['sv', 'swedish|swe'],
  ['da', 'danish'],
  ['no', 'norwegian'],
  ['fi', 'finnish'],
];

const START = String.raw`(?<![\p{L}\p{N}])`;
const END = String.raw`(?![\p{L}\p{N}])`;
const SUBTITLE_SUFFIX = String.raw`(?:[ ._-]?(?:subs?|subbed|subtitles?|st)${END})`;

const WORD_PATTERNS = WORD_LANGUAGES.map(([code, words]) => ({
  code,
  audio: new RegExp(`${START}(?:${words})${END}(?!${SUBTITLE_SUFFIX})`, 'iu'),
  subtitle: new RegExp(`${START}(?:${words})${SUBTITLE_SUFFIX}`, 'iu'),
}));

const FRENCH_SUBTITLES = new RegExp(`${START}(?:vost[ ._-]?(?:french|fr|f)|vost|subfrench|stfr)${END}`, 'iu');
const VF2 = new RegExp(`${START}vf2${END}`, 'iu');
const GUESSED_FLAG = /~\s*[\u{1F1E6}-\u{1F1FF}]{2}/gu;
const MORE_LANGUAGES = /[\u{1F1E6}-\u{1F1FF}]{2}[^\n\u{1F1E6}-\u{1F1FF}]{0,3}\+\d/u;
const MULTI = new RegExp(`${START}(?:multi|dual)(?:[ ._-]?audio)?${END}(?!${SUBTITLE_SUFFIX})`, 'iu');

// "Subs: French, German", "SUB.ITA.ENG", "Subtitles: 🇫🇷 🇩🇪"
const ANY_LANGUAGE = `(?:(?:${WORD_LANGUAGES.map(([, words]) => words).join('|')})${END}|[\\u{1F1E6}-\\u{1F1FF}]{2})`;
const SEPARATORS = String.raw`(?:(?!\n)[\s.,:;/|+&_()\[\]-])`;
const SUBTITLE_LIST = new RegExp(
  `${START}(?:subs?|subbed|subtitles?|sous-titres?|legendas?)${SEPARATORS}+${ANY_LANGUAGE}(?:${SEPARATORS}*${ANY_LANGUAGE})*`,
  'giu',
);

// Everything before the year, episode or resolution is the title itself, which
// may well contain a language name ("The French Dispatch", "The Italian Job").
// Without any of those, a language right before a technical tag also counts.
const RELEASE_TAGS_START = new RegExp(
  [
    String.raw`[([. _-](?:19|20)\d{2}[)\]. _-]`,
    String.raw`s\d{1,2}[ ._-]?e\d{1,3}`,
    String.raw`[ ._[(-]s\d{1,2}[ ._\])-]`,
    String.raw`\d{3,4}p`,
    `${START}(?:vostfr|multi|${WORD_LANGUAGES.map(([, words]) => words).join('|')})[ ._-](?:web|web-?rip|web-?dl|blu-?ray|b[dr]rip|dvd-?rip|hd-?rip|hdtv|[xh]26[45])${END}`,
  ].join('|'),
  'iu',
);

export interface LanguageInfo {
  audio: string[];
  subtitles: string[];
  /** The release says "MULTI"/"Dual audio" */
  multi: boolean;
  /** Languages the addon itself marks as a guess: "~🇫🇷" */
  guessed: string[];
  /** The addon shortened its list: "🇫🇷 🇬🇧 +6" */
  hasMore: boolean;
}

/** Drops "fr" when "fr-FR" or "fr-CA" is already known. */
export function dedupeLanguages(codes: readonly string[]): string[] {
  const unique = [...new Set(codes)];
  return unique.filter((code) => !unique.some((other) => other.startsWith(`${code}-`)));
}

export function releaseTags(releaseName: string): string {
  const match = RELEASE_TAGS_START.exec(releaseName);
  return match ? releaseName.slice(match.index) : '';
}

function languagesFromFlags(text: string): string[] {
  const flags = text.match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) ?? [];
  return flags.flatMap((flag) => {
    const country = [...flag].map((c) => String.fromCharCode((c.codePointAt(0) ?? 0) - 0x1f1e6 + 65)).join('');
    return FLAG_LANGUAGES[country] ?? [];
  });
}

/**
 * @param releaseNames torrent or file names, where the movie title must be skipped
 * @param details free text written by the addon (flags, "Audio: French"…)
 */
export function parseLanguages(releaseNames: readonly string[], details: string): LanguageInfo {
  const tags = releaseNames.map(releaseTags).join(' | ');
  const text = `${tags} | ${details}`;

  const subtitleLists = (text.match(SUBTITLE_LIST) ?? []).join(' | ');
  // "VOST.FRENCH" and "Subs: French" must not read as French audio.
  const audioText = text.replace(SUBTITLE_LIST, ' ').replace(new RegExp(FRENCH_SUBTITLES, 'giu'), ' ');
  const spoken = [
    ...WORD_PATTERNS.filter((p) => p.audio.test(audioText)).map((p) => p.code),
    ...(VF2.test(text) ? ['fr-FR', 'fr-CA'] : []),
  ];
  const multi = MULTI.test(text);
  const hasFrenchSubtitles = FRENCH_SUBTITLES.test(text);
  const isSpokenFrench = spoken.some((code) => code.startsWith('fr'));

  const flagText = details.replace(SUBTITLE_LIST, ' ');
  const guessed = dedupeLanguages(languagesFromFlags((flagText.match(GUESSED_FLAG) ?? []).join(' ')));

  // Addons show a French flag for VOSTFR releases, whose audio is not French.
  const fromFlags = languagesFromFlags(flagText.replace(GUESSED_FLAG, ' ')).filter(
    (code) => !(code.startsWith('fr') && hasFrenchSubtitles && !isSpokenFrench && !multi),
  );

  const audio = dedupeLanguages([...spoken, ...fromFlags]);
  return {
    audio,
    subtitles: dedupeLanguages([
      ...WORD_PATTERNS.filter((p) => p.subtitle.test(text) || p.audio.test(subtitleLists)).map((p) => p.code),
      ...languagesFromFlags(subtitleLists),
      ...(hasFrenchSubtitles ? ['fr'] : []),
    ]),
    multi,
    guessed: guessed.filter((code) => !audio.some((known) => matchesLanguage(code, known))),
    hasMore: MORE_LANGUAGES.test(flagText),
  };
}

const NON_STANDARD_CODES: Record<string, string> = {
  pob: 'pt-BR', pb: 'pt-BR', spl: 'es-419', spn: 'es', ea: 'es-419', zht: 'zh', zhe: 'zh', ze: 'zh', scc: 'sr',
};

const displayNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const NAME_TO_CODE = new Map(
  [...new Set([...Object.values(FLAG_LANGUAGES), ...WORD_LANGUAGES.map(([code]) => code)])].map(
    (code) => [(displayNames.of(code) ?? code).toLowerCase(), code] as const,
  ),
);

export function languageName(code: string): string {
  try {
    return displayNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Accepts "fr", "fre", "fra", "French", "français", "VFQ", "pt-br"… Returns null when unknown. */
export function normalizeLanguage(input: string): string | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  const known = NON_STANDARD_CODES[value] ?? NAME_TO_CODE.get(value);
  if (known) return known;
  if (/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/.test(value)) {
    try {
      const locale = new Intl.Locale(value);
      if (displayNames.of(locale.language)) return locale.region ? `${locale.language}-${locale.region}` : locale.language;
    } catch {
      // Not a language code: try the words below.
    }
  }
  return WORD_LANGUAGES.find(([, words]) => new RegExp(`^(?:${words})$`, 'iu').test(value))?.[0] ?? null;
}

/** "fr" matches "fr", "fr-FR" and "fr-CA", but "fr-CA" only matches itself. */
export function matchesLanguage(wanted: string, actual: string): boolean {
  return actual === wanted || actual.startsWith(`${wanted}-`);
}
