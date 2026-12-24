import type { GeoCandidate, GeoResolver, GeoSearchQuery } from './types';

export type SearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; hits: GeoCandidate[] }
  | { status: 'none' }
  | { status: 'error'; message: string };

/** Minimum letters before the service is asked. */
export const MIN_QUERY = 2;

/** Run one search and turn the outcome into a screen state. Never throws; an aborted search gives null (ignore it). */
export async function runSearch(resolver: GeoResolver, q: GeoSearchQuery, signal?: AbortSignal): Promise<SearchState | null> {
  if (q.text.trim().length < MIN_QUERY) return { status: 'idle' };
  try {
    const hits = await resolver({ ...q, text: q.text.trim() }, signal);
    if (signal?.aborted) return null;
    return hits.length ? { status: 'ok', hits } : { status: 'none' };
  } catch {
    if (signal?.aborted) return null;
    return { status: 'error', message: 'The place search did not answer. Try again.' };
  }
}
