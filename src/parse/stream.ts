import { parseLanguages, releaseTags } from './languages.js';

/** The stream object defined by the Stremio addon protocol. */
export interface RawStream {
  name?: string | null;
  title?: string | null;
  description?: string | null;
  url?: string | null;
  ytId?: string | null;
  infoHash?: string | null;
  externalUrl?: string | null;
  behaviorHints?: {
    filename?: string | null;
    videoSize?: number | null;
    bingeGroup?: string | null;
  } | null;
}

export const QUALITIES = ['cam', '480p', '576p', '720p', '1080p', '1440p', '2160p'] as const;
export type Quality = (typeof QUALITIES)[number];
export type SourceKind = 'torrent' | 'direct' | 'youtube';

export interface Source {
  addon: string;
  release: string;
  kind: SourceKind;
  quality: Quality | null;
  /** HDR, Dolby Vision, REMUX, HEVC… */
  tags: string[];
  audio: string[];
  subtitles: string[];
  multi: boolean;
  /** Not stated by the release: guessed by the addon, or the original language of the title */
  likelyAudio: string[];
  /** The source has other languages, without saying which */
  hasUnlistedAudio: boolean;
  sizeGB: number | null;
  seeders: number | null;
  /** true: ready on the debrid service, false: must be downloaded there first */
  cached: boolean | null;
}

export interface Service {
  addon: string;
  name: string;
  offer: string;
  url: string;
}

export type ParsedStream =
  | { type: 'source'; source: Source }
  | { type: 'service'; service: Service }
  | { type: 'notice'; text: string };

const MAX_TEXT = 160;
const VIDEO_FILE = /\.(?:mkv|mp4|m4v|avi|ts|mov|wmv)$/iu;

/** Addon text is third-party data: keep it on one short, printable line, without links that may hold a key. */
export function cleanText(text: string, max = MAX_TEXT): string {
  const line = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/giu, '[link]').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const token = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu');

const QUALITY_PATTERNS: ReadonlyArray<readonly [Quality, RegExp]> = [
  ['cam', token('(?:hd-?)?cam(?:-?rip)?|(?:hd-?)?ts(?:-?rip)?|telesync|telecine|hd-?tc')],
  ['2160p', token('2160p|4k|uhd')],
  ['1440p', token('1440p|2k|qhd')],
  ['1080p', token('1080[pi]|fhd|full ?hd')],
  ['720p', token('720p')],
  ['576p', token('576p')],
  ['480p', token('480p|360p|dvdrip|dvd|sd')],
];

const TAG_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['Dolby Vision', token('dv|dovi|dolby[ ._]?vision')],
  ['HDR10+', /hdr10(?:\+|plus)/iu],
  ['HDR', token('hdr|hdr10')],
  ['REMUX', token('remux|bdremux|uhdremux')],
  ['BluRay', token('blu-?ray|bdrip|brrip')],
  ['WEB-DL', token('web-?dl|web')],
  ['WEBRip', token('web-?rip')],
  ['HEVC', token('hevc|[xh][. ]?265')],
  ['AV1', token('av1')],
  ['H.264', token('avc|[xh][. ]?264')],
  ['Atmos', token('atmos')],
  ['3D', token('3d|h-?sbs|sbs')],
  ['AI upscaled', token('(?:ai[ ._-]?)?upscaled?')],
];

function findQuality(tagText: string): Quality | null {
  return QUALITY_PATTERNS.find(([, pattern]) => pattern.test(tagText))?.[0] ?? null;
}

function findSizeGB(raw: RawStream, text: string): number | null {
  const bytes = raw.behaviorHints?.videoSize;
  if (typeof bytes === 'number' && bytes > 0) return Math.round((bytes / 1024 ** 3) * 100) / 100;
  // "Go" and "Mo" are the French units. "Mb/s" is a bitrate.
  const match = /(\d+(?:[.,]\d+)?)\s*(T[Bbo]|G[Bbo]|M[Bbo]|[GM]iB|[gm]b)\b(?!\/s)/.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const value = Number(match[1].replace(',', '.'));
  const unit = match[2][0]?.toUpperCase();
  const gigabytes = unit === 'T' ? value * 1024 : unit === 'M' ? value / 1024 : value;
  return Math.round(gigabytes * 100) / 100;
}

function findSeeders(text: string): number | null {
  const match = /(?:👤|👥|🌱|seed(?:er)?s?\s*:?)\s*(\d+)/iu.exec(text);
  return match?.[1] ? Number(match[1]) : null;
}

function findCached(text: string): boolean | null {
  if (/\[[A-Z]{2,3} download\]|⏳|⬇️|\buncached\b/iu.test(text)) return false;
  if (/\[[A-Z]{2,3}\+\]|⚡|\bcached\b/iu.test(text)) return true;
  return null;
}

const FAILURE = /❌|🚫|\b(?:error|invalid|expired|denied|forbidden|unauthori[sz]ed|rate.?limit(?:ed)?|not configured|no streams?|no results?|api.?key)\b/iu;
const ACCOUNT_MESSAGE = /\b(?:subscription|premium|upgrade|renew|log ?in|sign ?in)\b/iu;
const PROMOTION = /\b(?:configur(?:e|ation)|settings|donat(?:e|ions?)|support (?:us|me)|ko-?fi|patreon|discord|telegram)\b/iu;

/** Some addons report their own failures as a fake, playable-looking stream. */
function isNotice(raw: RawStream, text: string, body: string, size: number | null): boolean {
  // The quality in the name proves nothing: "Addon 4K" may carry an error message.
  if (raw.infoHash || raw.behaviorHints?.filename || size !== null || findQuality(body)) return false;
  return [FAILURE, ACCOUNT_MESSAGE, PROMOTION].some((pattern) => pattern.test(text));
}

const MIN_SECRET_LENGTH = 6;

/** Links back to the addon ("Configure", "Donate") often embed the user's private settings. */
function pointsToAddon(link: URL, transportUrl: string): boolean {
  const addon = new URL(transportUrl);
  if (link.hostname === addon.hostname) return true;
  const settings = [...addon.pathname.split('/'), ...addon.searchParams.values()].filter((part) => part.length >= MIN_SECRET_LENGTH && part !== 'manifest.json');
  const target = decodeURIComponentSafe(link.href);
  return settings.some((part) => target.includes(decodeURIComponentSafe(part)));
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

export function parseStream(addon: string, raw: RawStream, transportUrl: string): ParsedStream | null {
  const name = raw.name ?? '';
  const body = raw.description ?? raw.title ?? '';
  const lines = body.split('\n').map((line) => line.trim()).filter(Boolean);
  const text = `${name}\n${body}`;

  if (raw.externalUrl && !raw.url && !raw.infoHash && !raw.ytId) {
    if (FAILURE.test(text)) return { type: 'notice', text: cleanText(text) };
    const link = httpUrl(raw.externalUrl);
    if (!link || PROMOTION.test(text) || pointsToAddon(link, transportUrl)) return null;
    return {
      type: 'service',
      service: {
        addon,
        name: cleanText(name || addon, 60),
        offer: cleanText(body, 80),
        url: link.href,
      },
    };
  }

  const kind: SourceKind | null = raw.infoHash ? 'torrent' : raw.url ? 'direct' : raw.ytId ? 'youtube' : null;
  if (!kind) return FAILURE.test(text) ? { type: 'notice', text: cleanText(text) } : null;

  // The extension must go: ".ts" would read as "telesync".
  const filename = (raw.behaviorHints?.filename ?? '').replace(/\.[a-z0-9]{2,4}$/i, '');
  const firstLine = lines[0] ?? '';
  // Season packs list the torrent name, then the file name, then the details.
  const isReleaseLine = (line: string, index: number) => index === 0 || VIDEO_FILE.test(line) || releaseTags(line) !== '';
  const releaseNames = [...lines.filter(isReleaseLine), filename].filter(Boolean);
  const details = lines.filter((line, index) => !isReleaseLine(line, index)).join('\n');
  // The binge group is the addon's own summary of the release: "4k|BluRay|HDR".
  const technicalText = [name, ...releaseNames.map((r) => releaseTags(r) || r), details, raw.behaviorHints?.bingeGroup ?? ''].join('\n').replace(/\|/g, ' ');

  const quality = findQuality(technicalText);
  const sizeGB = findSizeGB(raw, text);
  if (isNotice(raw, text, body, sizeGB)) return { type: 'notice', text: cleanText(text) };

  const { audio, subtitles, multi, guessed, hasMore } = parseLanguages(releaseNames, `${name}\n${details}`);
  return {
    type: 'source',
    source: {
      addon,
      release: cleanText(filename || firstLine || name || addon),
      kind,
      quality,
      tags: TAG_PATTERNS.filter(([, pattern]) => pattern.test(technicalText)).map(([tag]) => tag),
      audio,
      subtitles,
      multi,
      likelyAudio: guessed,
      hasUnlistedAudio: hasMore || (multi && audio.length === 0),
      sizeGB,
      seeders: findSeeders(text),
      cached: findCached(text),
    },
  };
}
