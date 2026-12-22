import * as z from 'zod/v4';
import { fetchJson, HttpError, UserError } from '../http.js';
import type { TitleType } from './addons.js';

const CINEMETA_URL = 'https://v3-cinemeta.strem.io';

const SearchSchema = z.object({
  metas: z
    .array(z.object({ id: z.string(), name: z.string(), releaseInfo: z.string().nullish() }))
    .nullish(),
});

const MetaSchema = z.object({
  meta: z.object({
    id: z.string(),
    name: z.string(),
    releaseInfo: z.string().nullish(),
    released: z.string().nullish(),
    imdbRating: z.string().nullish(),
    videos: z
      .array(
        z.object({
          season: z.number().nullish(),
          episode: z.number().nullish(),
          number: z.number().nullish(),
          name: z.string().nullish(),
          title: z.string().nullish(),
          released: z.string().nullish(),
        }),
      )
      .nullish(),
  }),
});

export interface Title {
  id: string;
  type: TitleType;
  name: string;
  year: string | null;
}

export interface Episode {
  season: number;
  episode: number;
  name: string | null;
  released: string | null;
}

export interface TitleDetails extends Title {
  released: string | null;
  imdbRating: string | null;
  episodes: Episode[];
}

export async function searchTitles(query: string, type?: TitleType): Promise<Title[]> {
  const types: TitleType[] = type ? [type] : ['movie', 'series'];
  const lists = await Promise.all(
    types.map(async (t) => {
      const url = `${CINEMETA_URL}/catalog/${t}/top/search=${encodeURIComponent(query)}.json`;
      const { metas } = SearchSchema.parse(await fetchJson(url));
      return (metas ?? []).map((m): Title => ({ id: m.id, type: t, name: m.name, year: m.releaseInfo || null }));
    }),
  );
  return lists.flat();
}

export async function getTitle(id: string, type?: TitleType): Promise<TitleDetails> {
  const types: TitleType[] = type ? [type] : ['movie', 'series'];
  for (const t of types) {
    const json = await fetchJson(`${CINEMETA_URL}/meta/${t}/${encodeURIComponent(id)}.json`).catch((error: unknown) => {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    });
    const meta = MetaSchema.safeParse(json).data?.meta;
    if (!meta) continue;
    return {
      id: meta.id,
      type: t,
      name: meta.name,
      year: meta.releaseInfo || null,
      released: meta.released || null,
      imdbRating: meta.imdbRating || null,
      episodes: (meta.videos ?? []).flatMap((v) => {
        const episode = v.episode ?? v.number;
        if (v.season == null || episode == null) return [];
        return [{ season: v.season, episode, name: v.name ?? v.title ?? null, released: v.released || null }];
      }),
    };
  }
  throw new UserError(`No ${type ?? 'movie or series'} found with the id ${id}.`);
}

const normalizeName = (name: string) =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface Match {
  title: Title;
  /** False when several titles fit, or when the name differs (translated titles often do). */
  isCertain: boolean;
  others: Title[];
}

export function pickMatch(query: string, candidates: readonly Title[], year?: number): Match | null {
  const inYear = year ? candidates.filter((c) => Math.abs(Number(c.year?.slice(0, 4)) - year) <= 1) : candidates;
  const pool = inYear.length > 0 ? inYear : candidates;
  const wanted = normalizeName(query);
  const exact = pool.filter((c) => normalizeName(c.name) === wanted);
  const title = exact[0] ?? pool[0];
  if (!title) return null;
  const others = [...exact, ...pool, ...candidates].filter((c, i, all) => c !== title && all.indexOf(c) === i);
  return { title, isCertain: exact.length === 1 && inYear.length > 0, others: others.slice(0, 5) };
}
