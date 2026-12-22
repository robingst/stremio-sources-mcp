import * as z from 'zod/v4';
import { checkAvailability, isFuture, type Availability, type Request, type Services } from './availability.js';
import { CERTAINTIES } from './matching.js';
import { audioLabel } from './format.js';

export const STATUSES = ['available', 'partial', 'streaming service only', 'not found', 'unknown', 'not released', 'title not found'] as const;

export const RowSchema = z.object({
  label: z.string(),
  id: z.string().nullable(),
  status: z.enum(STATUSES).describe('"partial": a source exists but misses a wish. "unknown": the check is incomplete, see the comment'),
  certainty: z.enum(CERTAINTIES).nullable().describe('How sure the language is'),
  quality: z.string().nullable(),
  audio: z.string().nullable(),
  sizeGB: z.number().nullable(),
  addon: z.string().nullable(),
  comment: z.string(),
});
export type Row = z.infer<typeof RowSchema>;

export const TableSchema = z.object({ rows: z.array(RowSchema), notes: z.array(z.string()) });

const MAX_PARALLEL = 4;

/** Like Promise.all, a few at a time, in the original order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export const emptyRow = (label: string, status: Row['status'], comment: string, id: string | null = null): Row => ({
  label, id, status, certainty: null, quality: null, audio: null, sizeGB: null, addon: null, comment,
});

const MAX_OTHERS = 2;

function titleDoubt(isCertain: boolean, others: readonly { name: string; year: string | null }[]): string {
  if (isCertain) return '';
  const names = others.slice(0, MAX_OTHERS).map((other) => `${other.name} (${other.year ?? 'no date'})`);
  return names.length > 0 ? `check the title, could be ${names.join(' or ')}` : 'check the title';
}

const joinComment = (...parts: string[]) => parts.filter(Boolean).join('; ');

export function toRow(label: string, result: Availability): Row {
  const { recommendation: best, title } = result;
  const incomplete = result.problems.join('; ');
  const doubt = titleDoubt(title.isCertain, title.others);

  if (!best) {
    if (result.services.length > 0) {
      const names = [...new Set(result.services.map((service) => service.name))].join(', ');
      return emptyRow(label, 'streaming service only', joinComment(names, incomplete, doubt), title.id);
    }
    return emptyRow(label, incomplete ? 'unknown' : 'not found', joinComment(incomplete, doubt), title.id);
  }
  const { source, misses } = best;
  return {
    label,
    id: title.id,
    status: misses.length === 0 ? 'available' : 'partial',
    certainty: best.certainty,
    quality: source.quality,
    audio: audioLabel(source),
    sizeGB: source.sizeGB,
    addon: source.addon,
    // A failed addon only matters when it could have had something better.
    comment: joinComment(best.isBySubtitles ? 'with subtitles' : '', misses.join(', '), misses.length > 0 ? incomplete : '', doubt),
  };
}

export interface BatchItem extends Omit<Request, 'limit'> {
  label: string;
}

export async function checkMany(items: readonly BatchItem[], services: Services): Promise<Row[]> {
  await services.originals.load(items.map((item) => item.details.id));
  return mapLimit(items, MAX_PARALLEL, async ({ label, ...request }) => {
    const { details, season, episode } = request;
    const released =
      details.type === 'movie'
        ? details.released
        : (details.episodes.find((e) => e.season === season && e.episode === episode)?.released ?? null);
    if (released && isFuture(released)) {
      const doubt = titleDoubt(request.isCertain ?? true, request.others ?? []);
      return emptyRow(label, 'not released', joinComment(`expected on ${released.slice(0, 10)}`, doubt), details.id);
    }
    return toRow(label, await checkAvailability({ ...request, limit: 0 }, services));
  });
}
