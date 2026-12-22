import type { Availability } from './availability.js';
import type { Row } from './batch.js';
import { languageName } from './parse/languages.js';
import type { Source } from './parse/stream.js';

const MAX_SUBTITLE_LANGUAGES = 25;

export function audioLabel(source: Pick<Source, 'audio' | 'likelyAudio' | 'hasUnlistedAudio'>): string {
  const stated = source.audio.map(languageName);
  const likely = source.likelyAudio.map((code) => `probably ${languageName(code)}`);
  const more = source.hasUnlistedAudio ? ['other languages not listed'] : [];
  return [...stated, ...likely, ...more].join(' + ') || 'language not stated';
}

function describeSource(source: Source): string {
  const parts = [
    [source.quality ?? 'unknown quality', ...source.tags].join(' '),
    `audio: ${audioLabel(source)}`,
    source.subtitles.length > 0 ? `subtitles: ${source.subtitles.map(languageName).join(', ')}` : null,
    source.sizeGB !== null ? `${source.sizeGB} GB` : null,
    source.seeders !== null ? `${source.seeders} seeders` : null,
    source.cached === true ? 'cached' : source.cached === false ? 'not cached' : null,
    source.kind,
    source.addon,
  ];
  return `${parts.filter(Boolean).join(' | ')}\n  ${source.release}`;
}

export const formatTitle = (title: { name: string; year: string | null; id: string; type: string }) =>
  `${title.name} (${title.year ?? 'no date'}, ${title.type}, ${title.id})`;

function headline(result: Availability): string {
  const { episode, title } = result;
  const name = `${formatTitle(title)}${episode ? ` S${episode.season}E${episode.episode}${episode.name ? ` "${episode.name}"` : ''}` : ''}`;
  if (result.matchingSources === 0 && result.services.length > 0 && result.isFiltered) {
    return `ONLY ON STREAMING SERVICES: ${name}: no source matches the filters, and the ${result.services.length} service offer(s) do not state their languages or quality.`;
  }
  if (result.isAvailable) {
    const counts = `${result.matchingSources} matching source(s) out of ${result.totalSources}, ${result.services.length} streaming service offer(s)`;
    if (result.certainty === 'likely') return `PROBABLY AVAILABLE: ${name}: ${counts}. The language is deduced, no source states it.`;
    if (result.certainty === 'possible') return `MAYBE AVAILABLE: ${name}: ${counts}. These sources have several languages without listing the requested one.`;
    return `AVAILABLE: ${name}: ${counts}.`;
  }
  const others = result.totalSources > 0 ? ` ${result.totalSources} other source(s) do not match the filters.` : '';
  // An addon that failed may well have had the title: do not claim a plain "no".
  if (result.problems.length > 0) return `NOTHING FOUND, but the check is incomplete: ${name}.${others}`;
  if (others) return `NOT AVAILABLE with these filters: ${name}.${others}`;
  return `NOT AVAILABLE: ${name}.`;
}

function formatRecommendation(result: Availability): string[] {
  const best = result.recommendation;
  if (!best) return [];
  const why = best.reasons.length > 0 ? `Why: ${best.reasons.join(', ')}.` : '';
  const misses = best.misses.length > 0 ? ` But: ${best.misses.join('; ')}.` : '';
  return ['', 'Recommended:', `- ${describeSource(best.source)}`, ...(why || misses ? [`  ${why}${misses}`] : [])];
}

export function formatAvailability(result: Availability): string {
  const { title, library } = result;
  const lines = [headline(result)];
  if (!title.isCertain) {
    const others = title.others.length > 0 ? ` Other candidates: ${title.others.map(formatTitle).join('; ')}.` : '';
    lines.push(`Check that this is the title the user meant.${others}`);
  }
  if (library) {
    const watched = library.timesWatched > 0 ? `watched ${library.timesWatched} time(s)` : 'not marked as watched';
    lines.push(`Library: ${library.inLibrary ? 'yes' : 'no'}, ${watched}.`);
  }
  if (title.seasons) lines.push(`Seasons in the catalog: ${title.seasons}.`);
  if (title.originalLanguage) lines.push(`Original language: ${languageName(title.originalLanguage)}.`);
  if (result.totalSources > 0) {
    const languages = [
      ...result.audioLanguages.map((l) => `${l.name} ${l.count}`),
      ...(result.sourcesWithoutLanguage ? [`not stated ${result.sourcesWithoutLanguage}`] : []),
    ];
    lines.push(`Audio, all sources: ${languages.join(', ')}.`);
    lines.push(`Quality, all sources: ${result.qualities.map((q) => `${q.quality} ${q.count}`).join(', ')}.`);
  }
  if (result.subtitleLanguages.length > 0) {
    const shown = result.subtitleLanguages.slice(0, MAX_SUBTITLE_LANGUAGES).map((l) => l.name);
    const hidden = result.subtitleLanguages.length - shown.length;
    lines.push(`Subtitles from addons: ${shown.join(', ')}${hidden > 0 ? ` and ${hidden} more` : ''}.`);
  }
  lines.push(...formatRecommendation(result));
  if (result.services.length > 0) {
    lines.push('', 'Streaming services:', ...result.services.map((s) => `- ${s.name}: ${s.offer || 'see link'} ${s.url}`));
  }
  if (result.otherSources.length > 0) {
    const hidden = result.matchingSources - 1 - result.otherSources.length;
    lines.push('', `Other matching sources${hidden > 0 ? ` (${hidden} more, raise the limit to see them)` : ''}:`, ...result.otherSources.map(({ source, certainty }) => `- ${certainty && certainty !== 'stated' ? `(language ${certainty}) ` : ''}${describeSource(source)}`));
  }
  lines.push('', `Addons checked: ${result.addons.map((a) => `${a.name} (${a.streams})`).join(', ') || 'none'}.`);
  if (result.problems.length > 0) lines.push('', ...result.problems.map((problem) => `Incomplete: ${problem}`));
  if (result.notes.length > 0) lines.push('', ...result.notes.map((note) => `Note: ${note}`));
  lines.push('', `Open in Stremio: ${result.openInStremio}`);
  return lines.join('\n');
}

const cell = (value: string) => value.replace(/\|/g, '/');

export function formatTable(intro: string, rows: readonly Row[], notes: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const { status } of rows) counts.set(status, (counts.get(status) ?? 0) + 1);
  const summary = [...counts].map(([status, count]) => `${count} ${status}`).join(', ');
  const body = rows.map((row) => {
    const status = row.status === 'available' && row.certainty && row.certainty !== 'stated' ? `available (language ${row.certainty})` : row.status;
    const best = [row.quality, row.sizeGB === null ? null : `${row.sizeGB} GB`].filter(Boolean).join(', ');
    // The id lets the next question target the same title.
    const label = row.id && !intro.includes(row.id) ? `${row.label} [${row.id}]` : row.label;
    return `| ${[label, status, best, row.audio ?? '', row.addon ?? '', row.comment].map(cell).join(' | ')} |`;
  });
  return [
    `${intro} ${summary}.`,
    '',
    '| Title | Status | Best source | Audio | Addon | Comment |',
    '|---|---|---|---|---|---|',
    ...body,
    ...(notes.length > 0 ? ['', ...notes.map((note) => `Note: ${note}`)] : []),
  ].join('\n');
}
