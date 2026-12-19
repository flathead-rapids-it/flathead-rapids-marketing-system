import type { Channel, PostStatus, ReelRenderSummary, ReelUsage } from './api';

export type LibraryFilter = 'all' | 'posted' | 'not_posted' | 'failed';
export const FILTERS: { id: LibraryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'posted', label: 'Posted' },
  { id: 'not_posted', label: 'Not posted' },
  { id: 'failed', label: 'Failed' },
];

/** One word set for a Reel's make state, used by the grid badge and the Drafts rows. */
export const RENDER_LABEL = { failed: 'Failed to make', making: 'Making now', stuck: 'Stuck while making' } as const;

/** The ?filter= value, or 'all' when it is missing or unknown. */
export const parseFilter = (v: string | null): LibraryFilter => FILTERS.find((f) => f.id === v)?.id ?? 'all';

/** What to say when nothing is shown. Null when something is. Filters run on loaded pages only, so with older pages left it says so. */
export function emptyMessage(loaded: number, shown: number, hasMore: boolean, pageSize: number): string | null {
  if (shown > 0) return null;
  if (loaded === 0) return hasMore ? null : 'No Reels yet. Make the first one.';
  return hasMore ? `None in the newest ${loaded > pageSize ? loaded : pageSize}. Show older Reels to look further.` : 'No Reels match this filter.';
}

export const CHANNEL_NAME: Record<Channel, string> = { facebook: 'Facebook', instagram: 'Instagram' };

export type Badges = {
  /** False while Studio does not send post summaries yet: show no badges at all. */
  known: boolean;
  published: Channel[];
  dryRun: boolean;
  /** The last attempt failed, or its outcome is unknown. */
  problem: boolean;
};

/** Posted badges of one Reel, from the posts summary of GET /reels. A test run never counts as posted. */
export function badgesFor(r: Pick<ReelRenderSummary, 'posts'>): Badges {
  const p = r.posts;
  if (!p) return { known: false, published: [], dryRun: false, problem: false };
  const published: Channel[] = [];
  if (p.published.instagram > 0) published.push('instagram');
  if (p.published.facebook > 0) published.push('facebook');
  return { known: true, published, dryRun: p.dry_run > 0, problem: p.failed > 0 || p.unknown > 0 };
}

/** A Reel that did not render counts as failed, so it shows under Failed. */
export function matchesFilter(r: ReelRenderSummary, f: LibraryFilter): boolean {
  const b = badgesFor(r);
  const renderFailed = r.status === 'failed';
  if (f === 'all') return true;
  if (f === 'failed') return renderFailed || b.problem;
  if (f === 'posted') return b.published.length > 0;
  // Not posted: nothing published. Before post data exists, every finished Reel is shown here.
  return b.published.length === 0 && !renderFailed;
}

/** Hidden Reels (archived) stay out of the library. */
export const visibleReels = (rows: ReelRenderSummary[], f: LibraryFilter) => rows.filter((r) => !r.archived_at && matchesFilter(r, f));

export const reelTitle = (r: Pick<ReelRenderSummary, 'title' | 'created_at'>) =>
  r.title?.trim() || `Reel of ${new Date(r.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;

export const reelMusic = (r: Pick<ReelRenderSummary, 'audio_id' | 'audio_title' | 'audio_artist'>): string | null => {
  const t = [r.audio_title, r.audio_artist].filter(Boolean).join(' · ');
  return t || null;
};

/** Where an old address goes. `search` is location.search; null means stay on the library. */
export function reelsRedirect(search: string): string | null {
  const q = new URLSearchParams(search);
  const render = q.get('render');
  if (render) return `/reels/view/?id=${encodeURIComponent(render)}`;
  if (q.has('photo') || q.has('video')) return `/reels/new/${search.startsWith('?') ? search : `?${search}`}`;
  return null;
}

/** Channels that already have a real post, newest first, for the repeat-post warning. */
export function alreadyPosted(u: Pick<ReelUsage, 'posts'> | null): { channel: Channel; at: string; link: string | null }[] {
  if (!u) return [];
  const seen = new Set<Channel>();
  const out: { channel: Channel; at: string; link: string | null }[] = [];
  const rows = u.posts.filter((p) => p.status === 'published').sort((a, b) => Date.parse(b.published_at ?? b.created_at) - Date.parse(a.published_at ?? a.created_at));
  for (const p of rows) {
    if (seen.has(p.channel)) continue;
    seen.add(p.channel);
    out.push({ channel: p.channel, at: p.published_at ?? p.created_at, link: p.permalink });
  }
  return out;
}

export const hasUnknownPost = (u: Pick<ReelUsage, 'posts'> | null) => !!u?.posts.some((p) => p.status === 'unknown');

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** The question before "Post this Reel" when it was posted before. Null when nothing was posted. */
export function repostWarning(u: Pick<ReelUsage, 'posts'> | null): string | null {
  const unknown = hasUnknownPost(u);
  const done = alreadyPosted(u);
  if (!done.length && !unknown) return null;
  const parts = done.map((d) => `Already posted to ${CHANNEL_NAME[d.channel]} on ${shortDate(d.at)}.`);
  if (unknown) parts.push('A post has an unknown result: Meta did not answer. Check Posts before you post again.');
  return `${parts.join(' ')} Post it again?`;
}

export const POST_STATUS_TEXT: Record<PostStatus, string> = {
  published: 'Published',
  dry_run: 'Test run',
  failed: 'Failed',
  unknown: 'Unknown',
  pending: 'Processing',
  deleted: 'Deleted',
};

export type Tone = 'good' | 'grey' | 'bad' | 'wait';
export const postTone = (s: PostStatus): Tone => (s === 'published' ? 'good' : s === 'failed' || s === 'unknown' ? 'bad' : s === 'pending' ? 'wait' : 'grey');

/** What the confirm sheet says is lost. A posted Reel gets Hide instead of Delete. */
export function deleteSheetText(title: string, posted: boolean, campaigns: number): string {
  if (posted) return `"${title}" was posted. Its posts stay on Facebook and Instagram. Hide it from this library instead.`;
  const used = campaigns > 0 ? ` ${campaigns} campaign${campaigns === 1 ? ' uses' : 's use'} it, so Delete is refused until they are removed.` : '';
  return `Delete "${title}"? Its video and picture are removed for good and cannot be brought back.${used}`;
}

/** The limits the planner enforces on a Reel attached to a post (services/07-campaign-planner/src/reel.ts). */
export const PICK_MIN_MS = 3_000;
export const PICK_MAX_MS = 90_000;
export const PICK_WIDTH = 1080;
export const PICK_HEIGHT = 1920;

export type TileState = 'ready' | 'making' | 'failed' | 'wrong_size' | 'hidden';

/** What a Reel tile is. Hidden wins, then the make state, then size and length. Size is checked only when Studio sends it. */
export function tileState(r: Pick<ReelRenderSummary, 'status' | 'archived_at' | 'duration_ms' | 'width' | 'height'>): TileState {
  if (r.archived_at) return 'hidden';
  if (r.status === 'failed') return 'failed';
  if (r.status !== 'complete') return 'making';
  const d = r.duration_ms;
  if (typeof d === 'number' && (d < PICK_MIN_MS || d > PICK_MAX_MS)) return 'wrong_size';
  if ((typeof r.width === 'number' && r.width !== PICK_WIDTH) || (typeof r.height === 'number' && r.height !== PICK_HEIGHT)) return 'wrong_size';
  return 'ready';
}

/** Short chip text per tile state. */
export const TILE_LABEL: Record<TileState, string> = { ready: 'Ready', making: RENDER_LABEL.making, failed: RENDER_LABEL.failed, wrong_size: 'Wrong size', hidden: 'Hidden' };

/** Why a tile cannot be picked, in plain words. Null when it can. */
export function tileReason(r: Pick<ReelRenderSummary, 'status' | 'archived_at' | 'duration_ms' | 'width' | 'height' | 'error'>): string | null {
  switch (tileState(r)) {
    case 'ready': return null;
    case 'making': return 'Still making. It can be used when it is ready.';
    case 'failed': return r.error?.trim() || 'This Reel did not finish. Open it to make it again.';
    case 'hidden': return 'Hidden from the library. Show it again to use it.';
    case 'wrong_size': {
      const d = r.duration_ms;
      if (typeof d === 'number' && (d < PICK_MIN_MS || d > PICK_MAX_MS)) return `A post needs a Reel of ${PICK_MIN_MS / 1000} to ${PICK_MAX_MS / 1000} seconds. This one is ${(d / 1000).toFixed(1)}.`;
      return `A post needs a Reel of ${PICK_WIDTH}x${PICK_HEIGHT}. This one is ${r.width}x${r.height}.`;
    }
  }
}

/** The short form of an object ID for the screen: the first 8 characters. The full ID is what gets copied. */
export const shortId = (id: string): string => id.slice(0, 8);

/** The link to a Reel's page, for the Copy link button. The page URL already carries the ID. */
export const reelLink = (origin: string, id: string): string => `${origin}/reels/view/?id=${encodeURIComponent(id)}`;

/** 83.4 seconds as 1:23. Not a number or negative gives 0:00. */
export function clock(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
