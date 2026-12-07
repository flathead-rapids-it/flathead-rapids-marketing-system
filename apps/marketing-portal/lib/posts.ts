// Post history rules as plain functions, so they can be tested without a screen.

import { hasAnyRole } from '@frys/web-auth';
import type { PublishedPost } from './api';

const CHANNEL_NAME = { facebook: 'Facebook', instagram: 'Instagram' } as const;

/** Delete is for admins only, and only for a post that is live. The API checks again. */
export function canDeletePost(account: Parameters<typeof hasAnyRole>[0], post: Pick<PublishedPost, 'status' | 'channel_post_id'>): boolean {
  return hasAnyRole(account, ['admin']) && post.status === 'published' && !!post.channel_post_id;
}

/** The live link, only when it is a plain https address. */
export function postLink(post: Pick<PublishedPost, 'status' | 'permalink'>): string | null {
  if (post.status !== 'published' || !post.permalink) return null;
  try {
    return new URL(post.permalink).protocol === 'https:' ? post.permalink : null;
  } catch {
    return null;
  }
}

export function deleteConfirmText(post: Pick<PublishedPost, 'channel'>): string {
  return `Delete this post from ${CHANNEL_NAME[post.channel]}? It will disappear from the public page. This cannot be undone.`;
}

// ---- Reels in history ----

export type PostReelState = 'processing' | 'published' | 'failed' | 'unknown' | 'practice' | 'deleted';

/**
 * shortcut: the list has no reel_job and no post kind. A post with no images is taken to be a Reel
 * (photo posts always have one or more). Use a real field when the Publisher adds one.
 */
export const isReelPost = (p: Pick<PublishedPost, 'asset_variant_ids' | 'reel_job'>): boolean => !!p.reel_job || p.asset_variant_ids.length === 0;

/** A Reel post is "processing" while it is pending: Meta makes the video before it goes live. */
export function postReelState(p: Pick<PublishedPost, 'status'>): PostReelState {
  switch (p.status) {
    case 'pending': return 'processing';
    case 'published': return 'published';
    case 'failed': return 'failed';
    case 'unknown': return 'unknown';
    case 'dry_run': return 'practice';
    default: return 'deleted';
  }
}

const NAME = { facebook: 'Facebook', instagram: 'Instagram' } as const;

/** The status words for a Reel post. */
export function reelPostLabel(p: Pick<PublishedPost, 'status' | 'channel' | 'reel_job'>): string {
  const s = postReelState(p);
  if (s === 'processing') return p.reel_job?.phase === 'publishing' ? `Publishing on ${NAME[p.channel]}` : `Processing at ${NAME[p.channel]}`;
  if (s === 'published') return 'Published';
  if (s === 'failed') return 'Failed';
  if (s === 'unknown') return 'Unknown (check Meta)';
  if (s === 'practice') return 'Practice run';
  return 'Deleted';
}

/** The list is refreshed while any Reel post is still processing. */
export const reelPostsBusy = (posts: Pick<PublishedPost, 'status' | 'asset_variant_ids' | 'reel_job'>[]): boolean =>
  posts.some((p) => p.status === 'pending' && isReelPost(p));

// ---- Address bar state (?status=, ?page=) ----

/** The ?status= value when it names a real status, else '' (All). */
export function statusParam(value: string | null, valid: readonly string[]): string {
  return value && valid.includes(value) ? value : '';
}

/** ?page= is 1-based in the link and 0-based in the list. Anything unusable is the first page. */
export function pageIndex(value: string | null): number {
  const n = parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 1 ? n - 1 : 0;
}

/** The ?page= value for a 0-based page. The first page leaves it out. */
export const pageParamValue = (index: number): string | null => (index > 0 ? String(index + 1) : null);
