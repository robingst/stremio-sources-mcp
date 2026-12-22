import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { OriginalLanguages } from '../src/originalLanguage.js';
import { AddonClient, type Addon } from '../src/stremio/addons.js';

afterEach(() => vi.unstubAllGlobals());

const addon = { transportUrl: 'https://slow.test/manifest.json', manifest: { id: 'slow', name: 'Slow', resources: ['stream'] } } as unknown as Addon;

describe('a slow addon', () => {
  let requests: number;
  let running: number;
  let mostRunning: number;

  function answerAfter(ms: number) {
    requests = running = mostRunning = 0;
    vi.stubGlobal('fetch', async () => {
      requests += 1;
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      await sleep(ms);
      running -= 1;
      return Response.json({ streams: [{ name: '1080p' }] });
    });
  }

  test('is not waited for, but its late answer serves the next question', async () => {
    answerAfter(60);
    const client = new AddonClient(20);
    expect(await client.streams(addon, 'movie', 'tt1')).toMatchObject({ items: [], error: expect.stringContaining('ask again') });
    await sleep(80);
    expect(await client.streams(addon, 'movie', 'tt1')).toMatchObject({ items: [{ name: '1080p' }], error: null });
    expect(requests).toBe(1);
  });

  test('is asked once when the same question comes several times', async () => {
    answerAfter(20);
    const client = new AddonClient(500);
    const answers = await Promise.all(Array.from({ length: 8 }, () => client.streams(addon, 'movie', 'tt1')));
    expect(answers.every((answer) => answer.items.length === 1)).toBe(true);
    expect(requests).toBe(1);
  });

  test('gets three requests at a time, and waiting in line does not count as slowness', async () => {
    answerAfter(20);
    const client = new AddonClient(45);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => client.streams(addon, 'movie', `tt${i}`)));
    expect(answers.every((answer) => answer.error === null)).toBe(true);
    expect(mostRunning).toBe(3);
  });

  test('is left alone after three late answers, without holding the others back', async () => {
    answerAfter(400);
    const client = new AddonClient(15);
    const start = performance.now();
    const answers = await Promise.all(Array.from({ length: 9 }, (_, i) => client.streams(addon, 'movie', `tt${i}`)));
    expect(requests).toBe(3);
    expect(answers.filter((answer) => answer.error?.includes('not asked'))).toHaveLength(6);
    expect(performance.now() - start).toBeLessThan(200);
  });

  test('gets one failure for one late answer, however many callers wait for it', async () => {
    answerAfter(60);
    const client = new AddonClient(20);
    await Promise.all(Array.from({ length: 5 }, () => client.streams(addon, 'movie', 'tt1')));
    await sleep(80);
    expect((await client.streams(addon, 'movie', 'tt2')).error).toContain('ask again');
    expect(requests).toBe(2);
  });

  test('gives its slots back once the late answers are in', async () => {
    answerAfter(40);
    const client = new AddonClient(15);
    await Promise.all(Array.from({ length: 2 }, (_, i) => client.streams(addon, 'movie', `tt${i}`)));
    await sleep(60);
    answerAfter(1);
    const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => client.streams(addon, 'movie', `tt1${i}`)));
    expect(answers.every((answer) => answer.error === null)).toBe(true);
    expect(mostRunning).toBe(3);
  });

  test('an error message that comes late is not kept', async () => {
    let title = 'Rate limited, error';
    vi.stubGlobal('fetch', async () => {
      await sleep(40);
      return Response.json({ streams: [{ name: 'Slow', title, url: 'https://x.test/a' }] });
    });
    const client = new AddonClient(15);
    await client.streams(addon, 'movie', 'tt1');
    await sleep(60);
    title = 'Movie 2021 1080p';
    await client.streams(addon, 'movie', 'tt1');
    await sleep(60);
    expect((await client.streams(addon, 'movie', 'tt1')).items).toMatchObject([{ title: 'Movie 2021 1080p' }]);
  });
});

describe('original languages', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'stremio-languages-'));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const movie = (id: string) => ({ id, countries: [] });
  function wikidata(answers: Record<string, string>, ms = 0) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      await sleep(ms);
      const bindings = Object.entries(answers).filter(([id]) => url.includes(id)).map(([id, code]) => ({ imdb: { value: id }, code: { value: code } }));
      return Response.json({ results: { bindings } });
    });
    return calls;
  }

  test('are asked once, then read from the disk', async () => {
    const calls = wikidata({ tt1: 'ko' });
    await new OriginalLanguages({ XDG_CONFIG_HOME: home }).load(['tt1', 'tt2']);
    const later = new OriginalLanguages({ XDG_CONFIG_HOME: home });
    await later.load(['tt1']);
    expect(later.of(movie('tt1'))).toBe('ko');
    expect(calls).toHaveLength(1);
    // tt2 had no answer: it is not saved, so that it can be asked again.
    expect(JSON.parse(await readFile(join(home, 'stremio-sources-mcp', 'original-languages.json'), 'utf8'))).toEqual({ tt1: ['ko'] });
  });

  test('share one request between questions asked together', async () => {
    const calls = wikidata({ tt1: 'ko', tt2: 'ja' }, 10);
    const languages = new OriginalLanguages({ XDG_CONFIG_HOME: home });
    await Promise.all([languages.load(['tt1', 'tt2']), languages.load(['tt1']), languages.load(['tt2'])]);
    expect(calls).toHaveLength(1);
    expect(languages.of(movie('tt2'))).toBe('ja');
  });

  test('never hold an answer back for long', async () => {
    wikidata({ tt1: 'ko' }, 600);
    const languages = new OriginalLanguages({ XDG_CONFIG_HOME: home });
    const start = performance.now();
    const loading = languages.load(['tt1']);
    await languages.settle(loading);
    expect(performance.now() - start).toBeLessThan(500);
    expect(languages.of(movie('tt1'))).toBeNull();
    await loading;
    expect(languages.of(movie('tt1'))).toBe('ko');
  });

  test('two sessions complete the same file', async () => {
    wikidata({ tt1: 'ko', tt2: 'ja' });
    const [first, second] = [new OriginalLanguages({ XDG_CONFIG_HOME: home }), new OriginalLanguages({ XDG_CONFIG_HOME: home })];
    await Promise.all([first.load([]), second.load([])]);
    await first.load(['tt1']);
    await second.load(['tt2']);
    expect(Object.keys(JSON.parse(await readFile(join(home, 'stremio-sources-mcp', 'original-languages.json'), 'utf8')))).toEqual(['tt1', 'tt2']);
  });
});
