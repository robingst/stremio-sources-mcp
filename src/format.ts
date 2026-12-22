import type { Availability } from './availability.js';
import { languageName } from './parse/languages.js';

type SourceRow = Availability['sources'][number];

const MAX_SUBTITLE_LANGUAGES = 25;

function audioLabel(source: SourceRow): string {
  const names = source.audio.map(languageName).join(' + ');
  if (source.multi) return names ? `${names} (multi)` : 'multi, languages not stated';
  return names || 'language not stated';
}

function formatSource(source: SourceRow): string {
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
  return `- ${parts.filter(Boolean).join(' | ')}\n  ${source.release}`;
}

const formatTitle = (title: { name: string; year: string | null; id: string; type: string }) =>
  `${title.name} (${title.year ?? 'no date'}, ${title.type}, ${title.id})`;

function headline(result: Availability): string {
  const { episode, title } = result;
  const name = `${formatTitle(title)}${episode ? ` S${episode.season}E${episode.episode}${episode.name ? ` "${episode.name}"` : ''}` : ''}`;
  if (result.matchingSources === 0 && result.services.length > 0 && result.isFiltered) {
    return `ONLY ON STREAMING SERVICES: ${name}: no source matches the filters, and the ${result.services.length} service offer(s) do not state their languages or quality.`;
  }
  if (result.isAvailable) {
    const counts = [
      `${result.matchingSources} matching source(s) out of ${result.totalSources}`,
      `${result.services.length} streaming service offer(s)`,
    ];
    return `AVAILABLE: ${name}: ${counts.join(', ')}.`;
  }
  const others = result.totalSources > 0 ? ` ${result.totalSources} other source(s) do not match the filters.` : '';
  // An addon that failed may well have had the title: do not claim a plain "no".
  if (result.addons.some((addon) => addon.problem)) return `NOTHING FOUND, but some addons failed: ${name}.${others}`;
  if (others) return `NOT AVAILABLE with these filters: ${name}.${others}`;
  return `NOT AVAILABLE: ${name}.`;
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
  if (result.services.length > 0) {
    lines.push('', 'Streaming services:', ...result.services.map((s) => `- ${s.name}: ${s.offer || 'see link'} ${s.url}`));
  }
  if (result.sources.length > 0) {
    lines.push('', `Best sources (${result.sources.length} of ${result.matchingSources}):`, ...result.sources.map(formatSource));
  }
  lines.push('', 'Addons checked:', ...result.addons.map((a) => `- ${a.name}: ${a.streams} result(s)${a.problem ? `, problem: ${a.problem}` : ''}`));
  if (result.notes.length > 0) lines.push('', ...result.notes.map((note) => `Note: ${note}`));
  lines.push('', `Open in Stremio: ${result.openInStremio}`);
  return lines.join('\n');
}
