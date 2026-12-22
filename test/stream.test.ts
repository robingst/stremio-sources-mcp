import { describe, expect, test } from 'vitest';
import { cleanText, parseStream, type RawStream, type Source } from '../src/parse/stream.js';

const ADDON_URL = 'https://addon.test/SECRETKEY/manifest.json';

function source(raw: RawStream): Source {
  const parsed = parseStream('Addon', raw, ADDON_URL);
  if (parsed?.type !== 'source') throw new Error(`expected a source, got ${parsed?.type}`);
  return parsed.source;
}

describe('parseStream', () => {
  test('reads a torrent description', () => {
    const result = source({
      name: 'Addon\n4k DV | HDR',
      title: 'Movie.2021.MULTI.VFF.2160p.WEB-DL.HEVC.DV.HDR10\n👤 89 💾 20.5 GB ⚙️ Tracker\n🇬🇧 / 🇫🇷',
      infoHash: 'x',
      behaviorHints: { filename: 'Movie.2021.MULTI.VFF.2160p.WEB-DL.mkv' },
    });
    expect(result).toEqual({
      addon: 'Addon', release: 'Movie.2021.MULTI.VFF.2160p.WEB-DL', kind: 'torrent', quality: '2160p',
      tags: ['Dolby Vision', 'HDR', 'WEB-DL', 'HEVC'], audio: ['fr-FR', 'en'], subtitles: [], multi: true,
      likelyAudio: [], hasUnlistedAudio: false,
      sizeGB: 20.5, seeders: 89, cached: null,
    });
  });

  test('does not mistake a .ts file for a telesync', () => {
    expect(source({ url: 'https://x.test/a', behaviorHints: { filename: 'Movie.2021.1080p.ts' } }).quality).toBe('1080p');
  });

  test('a telesync stays a cam even when it claims 1080p', () => {
    expect(source({ infoHash: 'x', title: 'Movie.2026.1080p.HDTS.x264' }).quality).toBe('cam');
  });

  test('words of the title are not technical tags', () => {
    expect(source({ infoHash: 'x', title: "Charlotte's Web 2006 1080p BluRay" }).tags).toEqual(['BluRay']);
  });

  test('skips the title in the file line of a season pack', () => {
    const result = source({ infoHash: 'x', title: 'Pack S01 1080p\nThe.Spanish.Princess.S01E01.1080p.mkv\n👤 3 💾 700 MB' });
    expect(result).toMatchObject({ audio: [], seeders: 3, sizeGB: 0.68 });
  });

  test.each([['[RD+] Addon 1080p', true], ['[RD download] Addon 1080p', false], ['Addon 1080p', null]])(
    'debrid state of "%s" is %s',
    (name, cached) => expect(source({ name, url: 'https://x.test/a' }).cached).toBe(cached),
  );

  test.each([['📦 10,5 Go · 📶 13 Mb/s', 10.5], ['📶 13 Mb/s', null], ['💾 700 MB', 0.68]])('size in "%s"', (line, size) => {
    expect(source({ infoHash: 'x', title: `Movie 2021 1080p\n${line}` }).sizeGB).toBe(size);
  });

  test('prefers the exact size given by the addon', () => {
    expect(source({ url: 'https://x.test/a', title: 'M 2021 720p 9 GB', behaviorHints: { videoSize: 2 * 1024 ** 3 } }).sizeGB).toBe(2);
  });

  test('an external link is a streaming service', () => {
    expect(parseStream('WatchHub', { name: 'Netflix', title: 'Subscription', externalUrl: 'https://netflix.test/1' }, ADDON_URL)).toEqual({
      type: 'service',
      service: { addon: 'WatchHub', name: 'Netflix', offer: 'Subscription', url: 'https://netflix.test/1' },
    });
  });

  test('an error disguised as a stream is not a source', () => {
    const raw = { name: 'Addon\nRD error', title: 'Invalid ApiKey/Token!', url: 'https://x.test/error.mp4' };
    expect(parseStream('Addon', raw, ADDON_URL)).toEqual({ type: 'notice', text: 'Addon RD error Invalid ApiKey/Token!' });
  });

  test('a movie called "Trial and Error" is still a source', () => {
    expect(source({ infoHash: 'x', title: 'Trial and Error 1997 720p' }).quality).toBe('720p');
  });

  test.each([
    { name: 'Addon 4K', title: 'Invalid API key', url: 'https://x.test/a' },
    { name: 'Addon', title: 'Your debrid subscription has ended', url: 'https://x.test/a' },
  ])('$title is a notice, whatever the name says', (raw) => {
    expect(parseStream('Addon', raw, ADDON_URL)?.type).toBe('notice');
  });

  test.each([
    { name: 'Addon', description: 'Settings', externalUrl: 'https://addon.test/SECRETKEY/configure' },
    { name: 'Addon', description: 'Open', externalUrl: 'https://addon.test/other' },
    { name: 'Addon', description: 'Open', externalUrl: 'https://elsewhere.test/?config=SECRETKEY' },
    { name: 'Donate', description: 'Thanks', externalUrl: 'https://ko-fi.test/me' },
    { name: 'More', description: 'Open', externalUrl: 'stremio:///detail/movie/tt1' },
  ])('$externalUrl is not a streaming service', (raw) => {
    expect(parseStream('Addon', raw, ADDON_URL)).toBeNull();
  });

  test('HDCAMRip is a cam', () => {
    expect(source({ infoHash: 'x', title: 'Movie.2026.1080p.HDCAMRip.x264' }).quality).toBe('cam');
  });

  test('a bare file name is not a language', () => {
    expect(source({ infoHash: 'x', title: 'Classics Pack 1080p\nThe French Connection.mkv\n👤 3' }).audio).toEqual([]);
  });

  test('never exposes the playback URL, which may hold a private key', () => {
    const result = parseStream('Addon', { name: 'Addon 1080p', url: 'https://x.test/SECRET/file.mkv' }, ADDON_URL);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});

test('cleanText keeps one short printable line', () => {
  expect(cleanText('a\n\u202Eb\u0007  c')).toBe('a b c');
  expect(cleanText('see https://x.test/KEY now')).toBe('see [link] now');
  expect(cleanText('x'.repeat(500))).toHaveLength(160);
});
