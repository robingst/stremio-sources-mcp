import { describe, expect, test } from 'vitest';
import { audioCertainty, recommend, selectMatching } from '../src/matching.js';
import { languageOfCountries, withOriginalLanguage } from '../src/originalLanguage.js';
import type { Source } from '../src/parse/stream.js';
import { NOTHING_WANTED, type Wanted } from '../src/preferences.js';

const source = (values: Partial<Source>): Source => ({
  addon: 'A', release: 'r', kind: 'direct', quality: '1080p', tags: [], audio: [], subtitles: [], multi: false,
  likelyAudio: [], hasUnlistedAudio: false, sizeGB: 5, seeders: null, cached: null, ...values,
});
const wanted = (values: Partial<Wanted>): Wanted => ({ ...NOTHING_WANTED, ...values });

describe('audioCertainty', () => {
  test.each([
    ['stated', { audio: ['fr-FR'] }, 'fr', 'stated'],
    ['plain French is probably VFF', { audio: ['fr'] }, 'fr-FR', 'likely'],
    ['plain French is only maybe VFQ', { audio: ['fr'] }, 'fr-CA', 'possible'],
    ['VFQ is not VFF', { audio: ['fr-CA'] }, 'fr-FR', null],
    ['a French movie is only maybe in VFQ', { likelyAudio: ['fr'] }, 'fr-CA', 'possible'],
    ['a French movie is probably in VFF', { likelyAudio: ['fr'] }, 'fr-FR', 'likely'],
    ['deduced', { likelyAudio: ['en'] }, 'en', 'likely'],
    ['MULTI without a list', { multi: true, hasUnlistedAudio: true }, 'fr', 'possible'],
    ['another language', { audio: ['en'] }, 'fr', null],
  ] as const)('%s', (_, values, language, expected) => {
    expect(audioCertainty(source({ ...values } as Partial<Source>), language)).toBe(expected);
  });
});

describe('recommend', () => {
  const pick = (sources: Source[], wishes: Partial<Wanted>) => recommend(sources, wanted(wishes));

  test('prefers the wanted language to a better picture', () => {
    const best = pick([source({ audio: ['en'], quality: '2160p' }), source({ audio: ['fr'], quality: '720p' })], { languages: ['fr'] });
    expect(best?.source.quality).toBe('720p');
    expect(best?.misses).toEqual([]);
  });

  test('falls back to subtitles, after the audio', () => {
    const vostfr = source({ subtitles: ['fr'], quality: '2160p' });
    expect(pick([vostfr], { languages: ['fr'], subtitles: ['fr'] })?.reasons[0]).toBe('French subtitles');
    expect(pick([vostfr, source({ audio: ['fr'] })], { languages: ['fr'], subtitles: ['fr'] })?.reasons[0]).toBe('French audio');
  });

  test('respects the order of the languages', () => {
    const best = pick([source({ audio: ['fr-CA'], quality: '2160p' }), source({ audio: ['fr-FR'] })], { languages: ['fr-FR', 'fr-CA'] });
    expect(best?.source.audio).toEqual(['fr-FR']);
  });

  test('leaves out sources over the size limit when another one fits', () => {
    const best = pick([source({ quality: '2160p', sizeGB: 90 }), source({ sizeGB: 12 })], { maxSizeGB: 15 });
    expect(best?.source.sizeGB).toBe(12);
  });

  test('takes the lightest source when all are over the limit', () => {
    const best = pick([source({ quality: '2160p', sizeGB: 89 }), source({ sizeGB: 18 })], { maxSizeGB: 15 });
    expect(best?.source.sizeGB).toBe(18);
  });

  test('explains that the variant is unknown', () => {
    expect(pick([source({ audio: ['fr'] })], { languages: ['fr-FR'] })?.reasons[0]).toBe('French audio (regional variant not stated)');
  });

  test('says what is missing when nothing fits', () => {
    const best = pick([source({ audio: ['fr'], quality: '480p', sizeGB: 20 })], { languages: ['fr'], minQuality: '1080p', maxSizeGB: 15 });
    expect(best?.misses).toEqual(['only 480p', '20 GB, over the 15 GB limit']);
  });

  test('avoids a torrent without seeders and a cam', () => {
    const dead = source({ kind: 'torrent', seeders: 0, quality: '2160p' });
    const cam = source({ quality: 'cam' });
    expect(pick([dead, cam, source({ quality: null, sizeGB: 1 })], {})?.source.sizeGB).toBe(1);
  });

  test('warns when only a dead torrent is left', () => {
    expect(pick([source({ kind: 'torrent', seeders: 0 })], {})?.misses).toEqual(['torrent without seeders']);
  });

  test('prefers a known size to an unknown one', () => {
    const best = pick([source({ sizeGB: null, seeders: 50 }), source({ sizeGB: 8, seeders: 1 })], { maxSizeGB: 15 });
    expect(best?.source.sizeGB).toBe(8);
    expect(pick([source({ sizeGB: null })], { maxSizeGB: 15 })?.misses).toEqual(['size not stated']);
  });

  test('gives no certainty when no wanted language is there', () => {
    expect(pick([source({ audio: ['en'] })], { languages: ['fr'] })?.certainty).toBeNull();
  });

  test('has nothing to recommend without sources', () => expect(pick([], {})).toBeNull());
});

test('selectMatching puts stated languages before deduced ones', () => {
  const list = [source({ hasUnlistedAudio: true, quality: '2160p' }), source({ likelyAudio: ['fr'] }), source({ audio: ['fr'], quality: '720p' }), source({ audio: ['en'] })];
  expect(selectMatching(list, wanted({ languages: ['fr'] })).map((s) => s.certainty)).toEqual(['stated', 'likely', 'possible']);
});

describe('original language', () => {
  test.each([
    [['France'], 'fr'], [['Canada', 'United States'], 'en'], [['France', 'United States'], null], [['Atlantis'], null], [[], null],
  ])('of %j is %s', (countries, expected) => expect(languageOfCountries(countries)).toBe(expected));

  test('completes a source that names no language, or a MULTI', () => {
    expect(withOriginalLanguage(source({}), 'ko').likelyAudio).toEqual(['ko']);
    expect(withOriginalLanguage(source({ audio: ['fr-FR'], multi: true }), 'en').likelyAudio).toEqual(['en']);
  });

  test('never adds to a source that states its language, nor repeats it', () => {
    expect(withOriginalLanguage(source({ audio: ['fr'] }), 'en').likelyAudio).toEqual([]);
    expect(withOriginalLanguage(source({ audio: ['fr-FR'], multi: true }), 'fr').likelyAudio).toEqual([]);
    expect(withOriginalLanguage(source({ likelyAudio: ['fr'] }), 'en').likelyAudio).toEqual(['fr']);
  });
});
