// Tells Analytics a post is live, so it makes the measured object and links it to the item at once (instead of waiting for a
// scheduled pass). Analytics does it with no Meta call and repeating it changes nothing. This must never break or delay a post:
// it never throws, it never waits more than 2 s, and the 30-minute Analytics tick links any post this call missed.
import { log, scrub } from './redact.js';

export interface CollectorInvoker {
  invoke(payload: { action: 'link_published'; post_id: string }): Promise<void>;
}

export type PublishedHook = (post: any) => Promise<void>;

const WAIT_MS = 2_000;

export function createLinkHook(invoker: CollectorInvoker | undefined, waitMs = WAIT_MS): PublishedHook {
  return async (post) => {
    if (!invoker || !post || post.status !== 'published' || !post.channel_post_id || !post.id) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        invoker.invoke({ action: 'link_published', post_id: String(post.id) }),
        new Promise<void>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), waitMs); }),
      ]);
    } catch (err) {
      log('analytics link failed', { post: post.id, error: scrub((err as Error).message) });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
