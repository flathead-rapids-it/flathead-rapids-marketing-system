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
