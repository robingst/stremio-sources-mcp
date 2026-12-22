import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Availability } from '../src/availability.js';
import type { Row } from '../src/batch.js';
import { createServer } from '../src/server.js';

// The tools only answer with text. The tests also look at what the text was made from.
const seen = vi.hoisted(() => ({ availability: null as unknown, rows: null as unknown }));
vi.mock('../src/format.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/format.js')>();
  return {
    ...real,
    formatAvailability: (result: Availability) => {
      seen.availability = result;
      return real.formatAvailability(result);
    },
    formatTable: (intro: string, rows: readonly Row[], notes: readonly string[]) => {
      seen.rows = rows;
      return real.formatTable(intro, rows, notes);
    },
  };
});

type Route = (body: Record<string, unknown> | null) => unknown;

const ADDON = 'https://addon.test/PRIVATE-KEY';
const addon = (name: string, base: string, resources: unknown[] = ['stream']) => ({
  transportUrl: `${base}/manifest.json`,
  manifest: { id: name, name, version: '1.0.0', resources, types: ['movie', 'series'], idPrefixes: ['tt'] },
});
const MOVIE = { id: 'tt1', name: 'Dune', releaseInfo: '2021' };

let configHome: string;
let routes: Record<string, Route>;
let client: Client;

async function connect(env: NodeJS.ProcessEnv): Promise<void> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([createServer({ XDG_CONFIG_HOME: configHome, ...env }).connect(serverSide), client.connect(clientSide)]);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  Object.assign(seen, { availability: null, rows: null });
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as Array<{ text: string }>;
  return { text: content?.text ?? '', isError: result.isError === true, data: seen.availability as Availability, rows: seen.rows as Row[] };
}

const rowsOf = (result: { rows: Row[] }) => result.rows;

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'stremio-sources-'));
  routes = {
    'https://api.strem.io/api/addonCollectionGet': () => ({
      result: { addons: [addon('Main', ADDON, ['stream', 'subtitles']), addon('Broken', 'https://broken.test'), { junk: true }] },
    }),
    'https://api.strem.io/api/datastoreGet': () => ({ result: [{ _id: 'tt1', type: 'movie', removed: false, temp: false, state: { timesWatched: 2 } }] }),
    'https://api.strem.io/api/getUser': () => ({ result: { email: 'someone@example.test' } }),
    'https://api.strem.io/api/logout': () => ({ result: { success: true } }),
    'https://v3-cinemeta.strem.io/catalog/movie/top/search=Dune.json': () => ({
      metas: [MOVIE, { id: 'tt2', name: 'Dune', releaseInfo: '1984' }],
    }),
    'https://v3-cinemeta.strem.io/catalog/series/top/search=Dune.json': () => ({ metas: [] }),
    'https://v3-cinemeta.strem.io/meta/movie/tt1.json': () => ({ meta: { ...MOVIE, released: '2021-10-22T00:00:00.000Z' } }),
    'https://v3-cinemeta.strem.io/meta/series/tt9.json': () => ({
      meta: { id: 'tt9', name: 'Show', releaseInfo: '2020–', videos: [{ season: 1, episode: 1, name: 'Pilot' }, { season: 2, episode: 3, name: 'Third' }] },
    }),
    [`${ADDON}/stream/movie/tt1.json`]: () => ({
      streams: [
        { name: '1080p', title: 'Dune.2021.FRENCH.1080p\n👤 5', infoHash: 'a' },
        { name: '2160p', title: 'Dune.2021.2160p\n👤 50\n🇬🇧', infoHash: 'b' },
        { name: '720p', title: 'Dune.2021.720p', infoHash: 'c', behaviorHints: { videoSize: 'oops' } },
      ],
    }),
    [`${ADDON}/subtitles/movie/tt1.json`]: () => ({ subtitles: [{ lang: 'fre' }, { lang: 'eng' }, { lang: 'fre' }] }),
    [`${ADDON}/stream/series/tt9%3A2%3A3.json`]: () => ({ streams: [{ title: 'Show.S02E03.1080p', infoHash: 'd' }] }),
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return Response.json(route(init?.body ? JSON.parse(String(init.body)) : null));
  });
});

afterEach(async () => {
  await client.close();
  vi.unstubAllGlobals();
  await rm(configHome, { recursive: true, force: true });
});

test('reports languages, qualities, subtitles, library and addon failures', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data, text } = await call('check_availability', { title: 'Dune', year: 2021 });
  expect(data).toMatchObject({
    isAvailable: true, totalSources: 3, sourcesWithoutLanguage: 1,
    title: { id: 'tt1', isCertain: true },
    library: { inLibrary: true, timesWatched: 2 },
    openInStremio: 'stremio:///detail/movie/tt1/tt1',
  });
  expect(data.audioLanguages.map((l) => l.code).sort()).toEqual(['en', 'fr']);
  expect(data.subtitleLanguages[0]).toEqual({ code: 'fr', name: 'French', count: 2 });
  expect(data.recommendation?.source.quality).toBe('2160p');
  expect(data.otherSources.map(({ source }) => source.quality)).toEqual(['1080p', '720p']);
  expect(data.problems).toEqual(['Broken: HTTP 404', '1 installed addon(s) could not be read']);
  expect(text).toMatch(/^AVAILABLE: Dune/);
  expect(text).toContain('1 installed addon(s) could not be read');
});

test('never leaks the private addon URL', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const outputs = [await call('check_availability', { title: 'Dune' }), await call('list_addons')];
  expect(JSON.stringify(outputs)).not.toContain('PRIVATE-KEY');
});

test('flags homonyms as uncertain when no year is given', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data, text } = await call('check_availability', { title: 'Dune' });
  expect(data.title.isCertain).toBe(false);
  expect(text).toContain('Dune (1984, movie, tt2)');
});

test('filters by language and quality', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const french = await call('check_availability', { imdb_id: 'tt1', language: 'French' });
  expect(french.data).toMatchObject({ matchingSources: 1, otherSources: [], recommendation: { source: { audio: ['fr'] } } });
  const none = await call('check_availability', { imdb_id: 'tt1', language: 'fr', min_quality: '2160p' });
  expect(none.data.isAvailable).toBe(false);
  expect(none.text).toMatch(/^NOTHING FOUND, but the check is incomplete.*3 other source/);
  const main = await call('check_availability', { imdb_id: 'tt1', language: 'fr', min_quality: '2160p', addon: 'Main' });
  expect(main.text).toMatch(/^NOT AVAILABLE with these filters/);
});

test('does not promise a language that a streaming service does not state', async () => {
  routes[`${ADDON}/stream/movie/tt1.json`] = () => ({ streams: [{ name: 'Netflix', title: 'Subscription', externalUrl: 'https://netflix.test/1' }] });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('check_availability', { imdb_id: 'tt1', language: 'fr' })).text).toMatch(/^ONLY ON STREAMING SERVICES/);
  expect((await call('check_availability', { imdb_id: 'tt1' })).text).toMatch(/^AVAILABLE/);
});

test('does not claim "not available" when an addon failed', async () => {
  delete routes[`${ADDON}/stream/movie/tt1.json`];
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('check_availability', { imdb_id: 'tt1' })).text).toMatch(/^NOTHING FOUND, but the check is incomplete/);
});

test('checks the requested episode', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data } = await call('check_availability', { imdb_id: 'tt9', season: 2, episode: 3 });
  expect(data).toMatchObject({ isAvailable: true, episode: { name: 'Third' } });
});

test.each([
  [{}, /Pass a title or an imdb_id/],
  [{ imdb_id: 'tt1', language: 'klingonish' }, /Unknown language/],
  [{ imdb_id: 'tt1', addon: 'nope' }, /Installed: Main, Broken/],
  [{ imdb_id: 'tt404' }, /No movie or series found/],
])('explains the mistake for %j', async (args, message) => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const result = await call('check_availability', args);
  expect(result.isError).toBe(true);
  expect(result.text).toMatch(message);
});

test('works without an account through STREMIO_ADDONS', async () => {
  routes[`${ADDON}/manifest.json`] = () => addon('Main', ADDON).manifest;
  await connect({ STREMIO_ADDONS: `${ADDON}/manifest.json` });
  const { data } = await call('check_availability', { imdb_id: 'tt1' });
  expect(data).toMatchObject({ isAvailable: true, library: null });
});

test('signs in with a link, stores a private key file, then signs out', async () => {
  let isApproved = false;
  routes['https://link.stremio.com/api/v2/create?type=Create'] = () => ({ result: { code: 'AB12', link: 'https://link.stremio.com/AB12' } });
  routes['https://link.stremio.com/api/v2/read?type=Read&code=AB12'] = () =>
    isApproved ? { result: { authKey: 'fresh-key' } } : { error: { code: 101, message: 'Invalid or expired token' } };
  await connect({});

  expect((await call('list_addons')).text).toContain('stremio_connect');
  expect((await call('stremio_connect')).text).toContain('https://link.stremio.com/AB12');
  expect((await call('list_addons')).isError).toBe(true);

  isApproved = true;
  expect((await call('list_addons')).text).toContain('Main 1.0.0');
  const file = join(configHome, 'stremio-sources-mcp', 'auth.json');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ authKey: 'fresh-key' });
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

  expect((await call('stremio_disconnect')).text).toContain('Signed out');
  await expect(stat(file)).rejects.toThrow();
});

test('an API failure never deletes the saved key', async () => {
  routes['https://link.stremio.com/api/v2/create?type=Create'] = () => ({ result: { code: 'AB12', link: 'https://link.stremio.com/AB12' } });
  routes['https://link.stremio.com/api/v2/read?type=Read&code=AB12'] = () => ({ result: { authKey: 'fresh-key' } });
  const failure = () => ({ error: { code: 99, message: 'Rate limited' } });
  routes['https://api.strem.io/api/getUser'] = failure;
  routes['https://api.strem.io/api/logout'] = failure;
  await connect({});
  await call('stremio_connect');
  expect((await call('stremio_connect')).text).toContain('Rate limited');
  expect((await call('stremio_disconnect')).isError).toBe(true);
  await expect(stat(join(configHome, 'stremio-sources-mcp', 'auth.json'))).resolves.toBeDefined();
});

test('an addon answer without a stream list is a failure', async () => {
  routes[`${ADDON}/stream/movie/tt1.json`] = () => ({});
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data } = await call('check_availability', { imdb_id: 'tt1' });
  expect(data.problems).toContain('Main: unreadable response');
});

test('one malformed stream does not hide the others', async () => {
  routes[`${ADDON}/stream/movie/tt1.json`] = () => ({ streams: [null, 'x', { title: 'Dune 2021 1080p', infoHash: 'a' }] });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('check_availability', { imdb_id: 'tt1' })).data.totalSources).toBe(1);
});

test('offers a new sign-in when the environment key has expired', async () => {
  routes['https://api.strem.io/api/getUser'] = () => ({ error: { code: 1, message: 'Session does not exist' } });
  await connect({ STREMIO_AUTH_KEY: 'old' });
  const result = await call('stremio_connect');
  expect(result.isError).toBe(true);
  expect(result.text).toContain('STREMIO_AUTH_KEY');
});

test('check_season returns one row per episode, with gaps and future episodes', async () => {
  routes['https://v3-cinemeta.strem.io/meta/series/tt9.json'] = () => ({
    meta: {
      id: 'tt9', name: 'Show', videos: [
        { season: 2, episode: 3, name: 'Third' }, { season: 2, episode: 1 }, { season: 2, episode: 2 },
        { season: 2, episode: 4, released: '2999-01-01T00:00:00.000Z' }, { season: 1, episode: 1 },
      ],
    },
  });
  routes['https://api.strem.io/api/addonCollectionGet'] = () => ({ result: { addons: [addon('Main', ADDON)] } });
  routes[`${ADDON}/stream/series/tt9%3A2%3A1.json`] = () => ({ streams: [{ title: 'Show.S02E01.FRENCH.1080p', infoHash: 'x' }] });
  routes[`${ADDON}/stream/series/tt9%3A2%3A2.json`] = () => ({ streams: [] });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const result = await call('check_season', { imdb_id: 'tt9', season: 2, language: 'fr' });
  expect(rowsOf(result).map((r) => [r.label, r.status])).toEqual([
    ['S2E1', 'available'], ['S2E2', 'not found'], ['S2E3 Third', 'partial'], ['S2E4', 'not released'],
  ]);
  expect(result.text).toContain('1 available, 1 not found, 1 partial, 1 not released');
  expect((await call('check_season', { imdb_id: 'tt9', season: 7 })).text).toContain('Known seasons: 1, 2');
});

test('compare_titles keeps the order and survives an unknown title', async () => {
  routes['https://v3-cinemeta.strem.io/catalog/movie/top/search=Nope.json'] = () => ({ metas: [] });
  routes['https://v3-cinemeta.strem.io/catalog/series/top/search=Nope.json'] = () => ({ metas: [] });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const rows = rowsOf(await call('compare_titles', { titles: ['Nope', 'Dune (2021)', 'tt1'], language: 'fr' }));
  expect(rows.map((r) => [r.id, r.status, r.audio])).toEqual([
    [null, 'title not found', null], ['tt1', 'available', 'French'], ['tt1', 'available', 'French'],
  ]);
});

test('preferences are saved, guide the recommendation and hide nothing', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('set_preferences')).text).toContain('no preference');
  expect((await call('set_preferences', { languages: ['VFF', 'VFF'], subtitles: ['fr'] })).text).toContain('French (France)');
  expect((await call('set_preferences', { min_quality: '1080p' })).text).toBe('Saved: audio French (France), otherwise subtitles in French, 1080p or better.');
  const { data } = await call('check_availability', { imdb_id: 'tt1' });
  expect(data).toMatchObject({ matchingSources: 3, recommendation: { certainty: 'likely', misses: [], source: { audio: ['fr'] } } });
  expect((await call('set_preferences', { languages: ['klingonish'] })).isError).toBe(true);
  expect((await call('set_preferences', { reset: true })).text).toBe('Preferences cleared.');
  expect((await call('set_preferences')).text).toContain('no preference');
});

test('deduces the original language from Wikidata, and says it is a deduction', async () => {
  const fetchRoutes = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
    url.startsWith('https://query.wikidata.org/')
      ? Response.json({ results: { bindings: [{ imdb: { value: 'tt1' }, code: { value: 'ko' } }] } })
      : fetchRoutes(url, init));
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data, text } = await call('check_availability', { imdb_id: 'tt1', language: 'ko' });
  expect(data).toMatchObject({ certainty: 'likely', matchingSources: 1, title: { originalLanguage: 'ko' } });
  expect(text).toMatch(/^PROBABLY AVAILABLE/);
});

test('what_to_watch checks the library within the time available', async () => {
  routes['https://api.strem.io/api/datastoreGet'] = () => ({
    result: [
      { _id: 'tt1', type: 'movie', name: 'Dune', removed: false, temp: false, _mtime: '2026-01-01', state: { timeOffset: 6_000_000, duration: 9_000_000 } },
      { _id: 'tt9', type: 'series', name: 'Show', removed: false, temp: false, state: {} },
      { _id: 'tt404', type: 'movie', name: 'Gone', removed: false, temp: false, state: {} },
    ],
  });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const result = await call('what_to_watch', { max_minutes: 60 });
  expect(rowsOf(result)).toMatchObject([{ id: 'tt1', status: 'available', label: 'Dune (2021): resume at 67%, 50 min' }]);
  expect(result.text).toContain('1 title(s) left out because their duration is unknown');
});

test('stops asking an addon that keeps failing', async () => {
  let requests = 0;
  const videos = Array.from({ length: 12 }, (_, i) => ({ season: 1, episode: i + 1 }));
  routes['https://v3-cinemeta.strem.io/meta/series/tt9.json'] = () => ({ meta: { id: 'tt9', name: 'Show', videos } });
  routes['https://api.strem.io/api/addonCollectionGet'] = () => ({ result: { addons: [addon('Busy', 'https://busy.test')] } });
  const fetchRoutes = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.startsWith('https://busy.test')) return fetchRoutes(url, init);
    requests += 1;
    return new Response('slow down', { status: 429 });
  });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const rows = rowsOf(await call('check_season', { imdb_id: 'tt9', season: 1 }));
  expect(rows).toHaveLength(12);
  expect(rows.every((r) => r.status === 'unknown')).toBe(true);
  expect(requests).toBeLessThanOrEqual(5);
});

test('the request comes before the preferences in the recommendation', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  await call('set_preferences', { languages: ['fr'] });
  const { data } = await call('check_availability', { imdb_id: 'tt1', min_quality: '2160p' });
  expect(data.recommendation?.source.quality).toBe('2160p');
  expect(data.recommendation?.misses).toEqual(['not in a wanted language']);
});

test('a table never says "not found" when nothing could be asked', async () => {
  routes['https://api.strem.io/api/addonCollectionGet'] = () => ({ result: { addons: [] } });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect(rowsOf(await call('compare_titles', { titles: ['tt1'] }))[0]).toMatchObject({ status: 'unknown', comment: 'no installed addon provides streams for this title' });
});

test('a catalog outage is not a missing title', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect(rowsOf(await call('compare_titles', { titles: ['Whatever'] }))[0]?.status).toBe('unknown');
});

test('a table names the other candidates', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect(rowsOf(await call('compare_titles', { titles: ['Dune'] }))[0]?.comment).toContain('could be Dune (1984)');
});

test('an error message served as a stream is not cached', async () => {
  routes['https://api.strem.io/api/addonCollectionGet'] = () => ({ result: { addons: [addon('Main', ADDON)] } });
  const working = routes[`${ADDON}/stream/movie/tt1.json`] as Route;
  routes[`${ADDON}/stream/movie/tt1.json`] = () => ({ streams: [{ name: 'Main', title: 'Rate limited, invalid token', url: 'https://x.test/a' }] });
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('check_availability', { imdb_id: 'tt1' })).data.totalSources).toBe(0);
  routes[`${ADDON}/stream/movie/tt1.json`] = working;
  expect((await call('check_availability', { imdb_id: 'tt1' })).data.totalSources).toBe(3);
});

test('answers with text only, and describes tools briefly', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { tools } = await client.listTools();
  expect(tools.every((tool) => tool.outputSchema === undefined)).toBe(true);
  expect(JSON.stringify(tools).length).toBeLessThan(9500);
  expect((await client.callTool({ name: 'check_availability', arguments: { imdb_id: 'tt1' } })).structuredContent).toBeUndefined();
});

test('reads the addon list once a minute, but list_addons is always fresh', async () => {
  let reads = 0;
  routes['https://api.strem.io/api/addonCollectionGet'] = () => {
    reads += 1;
    return { result: { addons: [addon('Main', ADDON)] } };
  };
  await connect({ STREMIO_AUTH_KEY: 'k' });
  await call('check_availability', { imdb_id: 'tt1' });
  await call('check_availability', { imdb_id: 'tt1' });
  expect(reads).toBe(1);
  await call('list_addons');
  expect(reads).toBe(2);
});

test('does not remember a failed addon list', async () => {
  const working = routes['https://api.strem.io/api/addonCollectionGet'] as Route;
  delete routes['https://api.strem.io/api/addonCollectionGet'];
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('check_availability', { imdb_id: 'tt1' })).isError).toBe(true);
  routes['https://api.strem.io/api/addonCollectionGet'] = working;
  expect((await call('check_availability', { imdb_id: 'tt1' })).isError).toBe(false);
});

test('an expired session is reported, even with a saved addon list', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  await call('check_availability', { imdb_id: 'tt1' });
  const expired = () => ({ error: { code: 1, message: 'Session does not exist' } });
  routes['https://api.strem.io/api/datastoreGet'] = expired;
  routes['https://api.strem.io/api/addonCollectionGet'] = expired;
  for (let i = 0; i < 2; i += 1) {
    expect(await call('check_availability', { imdb_id: 'tt1' })).toMatchObject({ isError: true, text: expect.stringContaining('expired') });
  }
});

test('the text keeps what the next question needs', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  expect((await call('compare_titles', { titles: ['Dune (2021)'] })).text).toContain('| Dune (2021) [tt1] |');
  expect((await call('check_season', { imdb_id: 'tt9', season: 2 })).text).toContain('| S2E3 Third |');
  expect((await call('check_availability', { imdb_id: 'tt9', season: 2, episode: 3 })).text).toContain('Seasons in the catalog: 2');
  const loose = await call('check_availability', { imdb_id: 'tt1', language: 'VFQ', limit: 5 });
  expect(loose.text).toMatch(/^MAYBE AVAILABLE/);
});
