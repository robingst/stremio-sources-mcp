import type { LibraryItem } from './stremio/account.js';
import type { TitleType } from './stremio/addons.js';
import type { TitleDetails } from './stremio/cinemeta.js';

const FINISHED_AT = 0.9;
const MS_PER_MINUTE = 60_000;

export type Shelf = 'in progress' | 'not started';

export interface Candidate {
  id: string;
  type: TitleType;
  name: string;
  shelf: Shelf;
  /** Share already watched, from 0 to 1 */
  progress: number;
  minutesLeft: number | null;
  season: number | null;
  episode: number | null;
  date: string;
}

function toCandidate(item: LibraryItem): Candidate | null {
  if ((item.type !== 'movie' && item.type !== 'series') || !/^tt\d+$/.test(item._id)) return null;
  const state = item.state;
  const offset = state?.timeOffset ?? 0;
  const duration = state?.duration ?? 0;
  const isInLibrary = !item.removed && !item.temp;
  // Same rule as the "Continue watching" row of Stremio.
  const isInProgress = offset > 0 && (!item.removed || item.temp === true);
  const wasWatched = (state?.timesWatched ?? 0) > 0 || (state?.flaggedWatched ?? 0) > 0;
  if (!isInProgress && !(isInLibrary && !wasWatched)) return null;

  const progress = duration > 0 ? Math.min(offset / duration, 1) : 0;
  if (isInProgress && item.type === 'movie' && progress >= FINISHED_AT) return null;
  const [, season, episode] = /:(\d+):(\d+)$/.exec(state?.video_id ?? '') ?? [];
  return {
    id: item._id,
    type: item.type,
    name: item.name,
    shelf: isInProgress ? 'in progress' : 'not started',
    progress,
    minutesLeft: isInProgress && duration > 0 ? Math.round((duration - offset) / MS_PER_MINUTE) : null,
    season: season ? Number(season) : null,
    episode: episode ? Number(episode) : null,
    date: state?.lastWatched || item._mtime || '',
  };
}

/** Most recent first. */
export function pickCandidates(items: readonly LibraryItem[], options: { type?: TitleType | undefined; shelf?: Shelf | undefined }): Candidate[] {
  return items
    .flatMap((item) => toCandidate(item) ?? [])
    .filter((c) => (!options.type || c.type === options.type) && (!options.shelf || c.shelf === options.shelf))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export interface ToWatch {
  season?: number;
  episode?: number;
  minutes: number | null;
  /** "resume at 40%", "next episode"… */
  hint: string;
}

/** What to play next. Null when the series has nothing left. */
export function nextToWatch(candidate: Candidate, details: TitleDetails): ToWatch | null {
  const percent = Math.round(candidate.progress * 100);
  const resume = { minutes: candidate.minutesLeft ?? details.runtimeMinutes, hint: percent > 0 ? `resume at ${percent}%` : 'just started' };
  if (candidate.type === 'movie') {
    return candidate.shelf === 'in progress' ? resume : { minutes: details.runtimeMinutes, hint: 'not started' };
  }
  const season = candidate.season ?? 1;
  const episode = candidate.episode ?? 1;
  if (candidate.shelf === 'not started') return { season, episode, minutes: details.runtimeMinutes, hint: 'not started' };
  if (candidate.progress < FINISHED_AT) return { season, episode, ...resume };

  const next = details.episodes
    .filter((e) => e.season > season || (e.season === season && e.episode > episode))
    .sort((a, b) => a.season - b.season || a.episode - b.episode)[0];
  return next ? { season: next.season, episode: next.episode, minutes: details.runtimeMinutes, hint: 'next episode' } : null;
}
