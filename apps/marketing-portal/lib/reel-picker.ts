import type { ReelRenderSummary } from './api';
import { badgesFor, reelMusic, reelTitle, tileState } from './reel-library';
import { shortId } from './deeplink';

export type PickFilter = 'all' | 'ready' | 'not_posted' | 'posted' | 'making' | 'failed' | 'hidden';
export const PICK_FILTERS: { id: PickFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'ready', label: 'Ready' },
  { id: 'not_posted', label: 'Not posted' },
  { id: 'posted', label: 'Posted' },
  { id: 'making', label: 'Making' },
  { id: 'failed', label: 'Failed' },
  { id: 'hidden', label: 'Hidden' },
];

/** Query names the picker keeps in the address: ?rq (search) and ?rf (filter), so they never clash with the objective list's ?oq and ?status. ?pick=reel is owned by the screen that opens the picker. */
export const PICK_PARAM = 'pick';
export const PICK_VALUE = 'reel';

/** The ?filter= value, or 'all' when it is missing or unknown. */
export const parsePickFilter = (v: string | null): PickFilter => PICK_FILTERS.find((f) => f.id === v)?.id ?? 'all';

/** Is the picker open? Only ?pick=reel opens it. */
export const isPickOpen = (v: string | null): boolean => v === PICK_VALUE;

/** One word set for the search: title, music, the Reel ID (full or the short code on the chip). */
export function matchesSearch(r: ReelRenderSummary, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = [reelTitle(r), reelMusic(r) ?? '', r.id, shortId(r.id)].join('\n').toLowerCase();
  return hay.includes(needle);
}

/** Does the Reel pass the filter? Hidden Reels show only under Hidden. */
export function matchesPickFilter(r: ReelRenderSummary, f: PickFilter): boolean {
  const s = tileState(r);
  if (f === 'hidden') return s === 'hidden';
  if (s === 'hidden') return false;
  if (f === 'all') return true;
  if (f === 'ready') return s === 'ready';
  if (f === 'making') return s === 'making';
  if (f === 'failed') return s === 'failed';
  const published = badgesFor(r).published.length > 0;
  return f === 'posted' ? published : !published;
}

/** Filter and search run on the loaded Reels, so they work when the server ignores ?q and ?status. */
export const pickerRows = (rows: ReelRenderSummary[], f: PickFilter, q: string): ReelRenderSummary[] =>
  rows.filter((r) => matchesPickFilter(r, f) && matchesSearch(r, q));

export type PickQuery = { q?: string; status?: string; archived?: boolean };

/**
 * The list calls one filter chip needs. Studio takes one status per call, so Making asks for
 * pending and processing separately and the caller merges them. Hidden asks for archived only;
 * every other chip asks for shown Reels only. The local filter still runs on the answer, so an
 * older Studio that ignores these gives the same tiles.
 */
export function pickQueries(f: PickFilter, q: string): PickQuery[] {
  const base: PickQuery = q ? { q } : {};
  if (f === 'hidden') return [{ ...base, archived: true }];
  if (f === 'making') return [{ ...base, status: 'pending', archived: false }, { ...base, status: 'processing', archived: false }];
  if (f === 'failed') return [{ ...base, status: 'failed', archived: false }];
  if (f === 'ready') return [{ ...base, status: 'complete', archived: false }];
  return [{ ...base, archived: false }];
}

/** Newest first, no repeats. Used to join the pending and processing answers. */
export function joinPages(pages: ReelRenderSummary[][]): ReelRenderSummary[] {
  const seen = new Set<string>();
  return pages
    .flat()
    .filter((r) => !seen.has(r.id) && !!seen.add(r.id))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/** The address changes that close the picker: the picker's own params all go. */
export const CLOSE_PICKER: Record<string, null> = { [PICK_PARAM]: null, rq: null, rf: null };

/** Only a ready Reel can be used. */
export const selectable = (r: ReelRenderSummary): boolean => tileState(r) === 'ready';

/** "In 3 posts". Null when unknown or zero. */
export function usedInLabel(n: number | null | undefined): string | null {
  if (!n || n < 1) return null;
  return n === 1 ? 'In 1 post' : `In ${n} posts`;
}

export const NO_REELS = 'No Reels yet.';

/** What to say when nothing is shown. Null when something is, or when more pages may hold a match. `query` is the search words; `filtered` is a filter other than All. */
export function pickerEmpty(loaded: number, shown: number, hasMore: boolean, query: string, filtered = false): string | null {
  if (shown > 0) return null;
  if (loaded === 0 && !query && !filtered) return hasMore ? null : NO_REELS;
  if (hasMore) return 'None in the newest Reels. Show older Reels to look further.';
  return query ? `No Reel matches "${query}".` : 'No Reels match this filter.';
}

/**
 * Which tile an arrow key moves to, from each tile's position. Left and Right step by one; Up and Down go to the
 * nearest tile in the row above or below; Home and End jump to the ends. Stays put at an edge.
 */
export function gridMove(pos: { x: number; y: number }[], i: number, key: string): number {
  const last = pos.length - 1;
  if (key === 'ArrowLeft') return Math.max(0, i - 1);
  if (key === 'ArrowRight') return Math.min(last, i + 1);
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  const dir = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
  if (!dir) return i;
  const rows = [...new Set(pos.map((p) => p.y))].sort((a, b) => a - b);
  const r = rows.indexOf(pos[i].y) + dir;
  if (r < 0 || r >= rows.length) return i;
  let best = -1;
  pos.forEach((p, n) => {
    if (p.y === rows[r] && (best < 0 || Math.abs(p.x - pos[i].x) < Math.abs(pos[best].x - pos[i].x))) best = n;
  });
  return best < 0 ? i : best;
}

type PageApi = { reelRenders: (limit: number, before: string | null, o?: PickQuery) => Promise<{ data: ReelRenderSummary[]; next_cursor?: string | null }> };
/**
 * One page for a chip. Making is two calls (pending, processing), so the older-pages cursor is one per call.
 * `cursors` null asks for the first page; a null entry means that call has no older page and is skipped.
 * `next` has one entry per call; all null means the end.
 */
export async function loadPickerPage(api: PageApi, filter: PickFilter, q: string, cursors: (string | null)[] | null, size = 20) {
  const pages = await Promise.all(
    pickQueries(filter, q).map((o, i) =>
      cursors && !cursors[i] ? Promise.resolve({ data: [] as ReelRenderSummary[], next_cursor: null as string | null }) : api.reelRenders(size, cursors ? cursors[i] : null, o),
    ),
  );
  return { data: pages.length > 1 ? joinPages(pages.map((p) => p.data)) : pages[0].data, next: pages.map((p) => p.next_cursor ?? null) };
}

/** Put fresh rows over the ones already loaded (same ID), keeping order. New IDs go first. */
export function mergeFresh(cur: ReelRenderSummary[], fresh: ReelRenderSummary[]): ReelRenderSummary[] {
  const byId = new Map(fresh.map((r) => [r.id, r]));
  const have = new Set(cur.map((r) => r.id));
  return [...fresh.filter((r) => !have.has(r.id)), ...cur.map((r) => byId.get(r.id) ?? r)];
}
