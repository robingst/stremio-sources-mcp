import { expect, test } from 'vitest';
import { nextToWatch, pickCandidates } from '../src/library.js';
import type { LibraryItem } from '../src/stremio/account.js';
import { parseRuntime, pickMatch, type Title, type TitleDetails } from '../src/stremio/cinemeta.js';

const item = (values: Partial<LibraryItem>, state: Partial<NonNullable<LibraryItem['state']>> = {}): LibraryItem => ({
  _id: 'tt1', name: 'T', type: 'movie', removed: false, temp: false, _mtime: '2026-01-01', state, ...values,
});
const details = { runtimeMinutes: 50, episodes: [{ season: 1, episode: 9 }, { season: 2, episode: 1 }] } as unknown as TitleDetails;
const HOUR = 3_600_000;

test('keeps titles in progress and titles never watched', () => {
  const items = [
    item({ _id: 'tt1' }),
    item({ _id: 'tt2' }, { timesWatched: 1 }),
    item({ _id: 'tt3', removed: true, temp: true }, { timeOffset: HOUR, duration: 2 * HOUR, lastWatched: '2026-05-01' }),
    item({ _id: 'tt4', removed: true }, { timeOffset: HOUR, duration: 2 * HOUR }),
    item({ _id: 'tt5' }, { timeOffset: 1.9 * HOUR, duration: 2 * HOUR }),
    item({ _id: 'tt6', type: 'other' }),
    item({ _id: 'kitsu:1', type: 'series' }),
  ];
  expect(pickCandidates(items, {}).map((c) => [c.id, c.shelf])).toEqual([['tt3', 'in progress'], ['tt1', 'not started']]);
  expect(pickCandidates(items, { shelf: 'not started' }).map((c) => c.id)).toEqual(['tt1']);
  expect(pickCandidates(items, { type: 'series' })).toEqual([]);
});

function next(state: Partial<NonNullable<LibraryItem['state']>>) {
  const [candidate] = pickCandidates([item({ type: 'series' }, state)], {});
  return candidate && nextToWatch(candidate, details);
}

test('resumes an episode, then moves to the next one, across seasons', () => {
  expect(next({ timeOffset: 0.25 * HOUR, duration: HOUR, video_id: 'tt1:1:9' })).toEqual({ season: 1, episode: 9, minutes: 45, hint: 'resume at 25%' });
  expect(next({ timeOffset: 0.95 * HOUR, duration: HOUR, video_id: 'tt1:1:9' })).toEqual({ season: 2, episode: 1, minutes: 50, hint: 'next episode' });
  expect(next({ timeOffset: 0.95 * HOUR, duration: HOUR, video_id: 'tt1:2:1' })).toBeNull();
  expect(next({})).toMatchObject({ season: 1, episode: 1, hint: 'not started' });
});

test.each([['113 min', 113], ['1h 53min', 113], ['2 h', 120], ['', null]])('runtime "%s"', (text, minutes) => {
  expect(parseRuntime(text)).toBe(minutes);
});

const title = (id: string, name: string, year: string, type: Title['type'] = 'movie'): Title => ({ id, name, year, type });

test('trusts the catalog ranking over an obscure namesake', () => {
  const found = [title('a', 'The Shawshank Redemption', '1994'), title('b', 'Les évadés', '1970')];
  expect(pickMatch('Les Évadés', found)).toMatchObject({ title: { id: 'a' }, isCertain: false, others: [{ id: 'b' }] });
  expect(pickMatch('Les Évadés', found, 1970)).toMatchObject({ title: { id: 'b' }, isCertain: true });
});

test('prefers the type whose first result has the exact name', () => {
  const found = [title('a', 'Breaking Bad Wolf', '2018'), title('b', 'Breaking Bad', '2008–2013', 'series')];
  expect(pickMatch('breaking bad', found)).toMatchObject({ title: { id: 'b' }, isCertain: true });
});
