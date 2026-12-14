// The rule: an Instagram post goes out only after the same post is live on Facebook. Facebook alone is allowed.
// Enforced here (the one choke point every real post passes), and also at save and at fire time in the Planner.
import { PolicyError } from './campaign.js';
import type { Graph } from './graph.js';
import * as store from './store.js';

export type Channel = 'facebook' | 'instagram';

/** Facebook first. Order of the other targets is kept. */
export const facebookFirst = (targets: Channel[]): Channel[] => [...targets].sort((a, b) => Number(b === 'facebook') - Number(a === 'facebook'));

export const FB_REQUIRED_MESSAGE = 'Instagram posts only after Facebook. This post is not on Facebook yet. Nothing was posted.';
export const FB_DID_NOT_POST = 'Not posted because Facebook did not post.';

/**
 * A real Instagram-only call needs a live Facebook post for the same post id. Dry-run rows never count.
 * allowPending (Reels only): a Facebook Reel that Meta is still processing is enough to START the Instagram Reel,
 * because the poller publishes Instagram only after the Facebook Reel is live.
 */
export async function requireFacebookPublished(db: store.Queryable, postId: string, targets: Channel[], allowPending = false): Promise<void> {
  if (!targets.includes('instagram') || targets.includes('facebook')) return; // not Instagram, or Facebook goes first in this same call
  const fb = await store.facebookState(db, postId);
  if (fb !== 'published' && !(allowPending && fb === 'pending')) throw new PolicyError(409, 'FB_REQUIRED', FB_REQUIRED_MESSAGE);
}

/**
 * Instagram's daily cap, read live before anything is posted when Instagram is part of the post (now or later).
 * Fail open: Meta refuses at the cap anyway. A full cap refuses the whole post, so Facebook is never posted alone by surprise.
 */
export async function requireInstagramRoom(graph: Graph | null, channels: unknown, targets: Channel[]): Promise<void> {
  const ig = targets.includes('instagram') || (Array.isArray(channels) && channels.includes('instagram'));
  if (!ig || !graph) return;
  const lim = await graph.publishingLimit().catch(() => null);
  if (lim && lim.used >= lim.total) {
    throw new PolicyError(409, 'IG_LIMIT', `Instagram's daily publishing limit is reached (${lim.used} of ${lim.total}). Nothing was posted.`);
  }
}
