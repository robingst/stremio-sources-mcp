import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Availability } from '../src/availability.js';
import { createServer } from '../src/server.js';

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
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as Array<{ text: string }>;
  return { text: content?.text ?? '', isError: result.isError === true, data: result.structuredContent as Availability };
}

beforeEach(async () => {
  configHome = await mkdtemp(join(tmpdir(), 'stremio-sources-'));
  routes = {
    'https://api.strem.io/api/addonCollectionGet': () => ({
      result: { addons: [addon('Main', ADDON, ['stream', 'subtitles']), addon('Broken', 'https://broken.test'), { junk: true }] },
    }),
    'https://api.strem.io/api/datastoreGet': () => ({ result: [{ removed: false, temp: false, state: { timesWatched: 2 } }] }),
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
  expect(data.sources.map((s) => s.quality)).toEqual(['2160p', '1080p', '720p']);
  expect(data.addons).toContainEqual({ name: 'Broken', streams: 0, problem: 'HTTP 404' });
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
  expect(french.data.sources.map((s) => s.audio)).toEqual([['fr']]);
  const none = await call('check_availability', { imdb_id: 'tt1', language: 'fr', min_quality: '2160p' });
  expect(none.data.isAvailable).toBe(false);
  expect(none.text).toMatch(/^NOTHING FOUND, but some addons failed.*3 other source/);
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
  expect((await call('check_availability', { imdb_id: 'tt1' })).text).toMatch(/^NOTHING FOUND, but some addons failed/);
});

test('checks the requested episode', async () => {
  await connect({ STREMIO_AUTH_KEY: 'k' });
  const { data } = await call('check_availability', { imdb_id: 'tt9', season: 2, episode: 3 });
  expect(data).toMatchObject({ isAvailable: true, episode: { name: 'Third' }, title: { seasons: 2 } });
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
  expect(data.addons[0]).toEqual({ name: 'Main', streams: 0, problem: 'unreadable response' });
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
