import { describe, expect, test } from 'vitest';
import { matchesLanguage, normalizeLanguage, parseLanguages } from '../src/parse/languages.js';

describe('parseLanguages', () => {
  test.each([
    ['Movie.2021.TRUEFRENCH.1080p.BluRay.x264', ['fr-FR'], []],
    ['Movie.2021.VFQ.1080p.WEB-DL', ['fr-CA'], []],
    ['Movie.2021.MULTI.VF2.2160p', ['fr-FR', 'fr-CA'], []],
    ['Movie.2021.VOSTFR.720p.HDTV', [], ['fr']],
    ['Movie.2021.VOST.FRENCH.DVDRip', [], ['fr']],
    ['Movie.2021.FRENCH.VOSTFR.1080p', ['fr'], ['fr']],
    ['Movie.2020.1080p.SUB.FRENCH', [], ['fr']],
    ['Movie.2020.1080p.Subs.French.English', [], ['fr', 'en']],
    ['Movie.2020.ITA.ENG.SUB.ITA.ENG.1080p', ['en', 'it'], ['en', 'it']],
    ['Movie.FRENCH.WEBRip.x264', ['fr'], []],
    ['Movie.2021.1080p.BluRay.ITA.ENG.x265', ['en', 'it'], []],
    ['Movie.2021.1080p.EngSubs', [], ['en']],
    ['Movie.2021.1080p.Eng.Subs', [], ['en']],
    ['Show.S01E02.GERMAN.720p.WEB', ['de'], []],
    ['Movie.2021.1080p.BluRay.x264', [], []],
  ])('%s', (release, audio, subtitles) => {
    expect(parseLanguages([release], '')).toMatchObject({ audio, subtitles });
  });

  test.each(['The.French.Dispatch.2021.1080p.WEB-DL', 'The Italian Job (2003) 1080p', 'The.Spanish.Princess.S01E01.720p'])(
    'ignores the language named in the title: %s',
    (release) => expect(parseLanguages([release], '').audio).toEqual([]),
  );

  test('reads the flags added by the addon', () => {
    expect(parseLanguages(['Movie 2021 1080p'], '🇬🇧 / 🇫🇷 / 🇧🇷').audio).toEqual(['en', 'fr', 'pt-BR']);
  });

  test('a French flag on a VOSTFR release means subtitles, not audio', () => {
    const result = parseLanguages(['Movie.2021.VOSTFR.1080p'], '🇫🇷');
    expect(result).toEqual({ audio: [], subtitles: ['fr'], multi: false, guessed: [], hasMore: false });
  });

  test('a subtitle line does not count as audio', () => {
    const result = parseLanguages(['Movie 2021 1080p'], 'Audio: 🇬🇧\nSubtitles: 🇫🇷 🇩🇪\n🇮🇹');
    expect(result).toMatchObject({ audio: ['en', 'it'], subtitles: ['fr', 'de'] });
    expect(parseLanguages([], 'Subs: French, German')).toMatchObject({ audio: [], subtitles: ['fr', 'de'] });
  });

  test('separates what the addon guesses from what it states', () => {
    expect(parseLanguages([], '🔊 DD+ 5.1 · ~🇬🇧 ~EN')).toMatchObject({ audio: [], guessed: ['en'], hasMore: false });
    expect(parseLanguages([], '🔊 Atmos · 🇫🇷 🇬🇧 🇩🇪 +7 FR/EN/DE +7')).toMatchObject({ audio: ['fr', 'en', 'de'], hasMore: true });
  });

  test('reads a list of three-letter codes', () => {
    expect(parseLanguages(['Dune.2021.Eng.Fre.Ger.Ita.Por.Spa.Cze.Pol.1080p'], '').audio.sort()).toEqual(
      ['cs', 'de', 'en', 'es', 'fr', 'it', 'pl', 'pt'],
    );
  });

  test('a precise variant replaces the generic language', () => {
    expect(parseLanguages(['Movie.2021.FRENCH.VFF.1080p'], '🇫🇷').audio).toEqual(['fr-FR']);
  });

  test('multi subtitles are not multi audio', () => {
    expect(parseLanguages(['Movie.2021.1080p.Multi.Subs'], '').multi).toBe(false);
    expect(parseLanguages(['Movie.2021.MULTi.1080p'], '').multi).toBe(true);
  });
});

test.each([
  ['fr', 'fr'], ['fre', 'fr'], ['French', 'fr'], ['français', 'fr'], ['VFQ', 'fr-CA'], ['fr-ca', 'fr-CA'],
  ['pob', 'pt-BR'], ['pt-br', 'pt-BR'], ['eng', 'en'], ['Japanese', 'ja'], ['latino', 'es-419'], ['klingonish', null], ['', null],
])('normalizeLanguage(%s) is %s', (input, expected) => expect(normalizeLanguage(input)).toBe(expected));

test('a generic language matches its variants, not the reverse', () => {
  expect(matchesLanguage('fr', 'fr-CA')).toBe(true);
  expect(matchesLanguage('fr-CA', 'fr')).toBe(false);
});
