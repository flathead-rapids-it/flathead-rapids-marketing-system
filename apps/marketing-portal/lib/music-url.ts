import { readParam } from './deeplink';
import { BPM_BANDS, TRACK_MOODS, type BpmBand, type Filter } from './music-filter';

/** The music search and chips kept in the address (?q=&mood=&band=), so Back from the next step finds them again. */
export function musicFromSearch(search: string): { q: string; filter: Filter } {
  const mood = readParam(search, 'mood');
  const band = readParam(search, 'band');
  return {
    q: readParam(search, 'q') ?? '',
    filter: {
      mood: (TRACK_MOODS as readonly string[]).includes(mood ?? '') ? (mood as Filter['mood']) : null,
      band: band && band in BPM_BANDS ? (band as BpmBand) : null,
    },
  };
}
