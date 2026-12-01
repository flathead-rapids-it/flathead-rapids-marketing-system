// Helpers for the campaign image picker: which photos have post images, and plain error text.

import { ApiError, type Variant } from './api';
import { PRESET_ORDER } from './crop';

/** Only finished post images can go in a campaign, shown in the usual size order. */
export function usableVariants(list: Variant[]): Variant[] {
  return list.filter((v) => v.status === 'complete').sort((a, b) => PRESET_ORDER.indexOf(a.preset) - PRESET_ORDER.indexOf(b.preset));
}

/** Plain words for a failed "Create post images" call. */
export function createErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 422) return 'Only photos approved by moderation can be used.';
    if (e.status === 504 || e.status === 502 || e.status === 503) return 'That took too long. Please try again.';
    return e.message || 'Could not create post images. Please try again.';
  }
  return 'Could not create post images. Check your connection and try again.';
}

/** Runs `fn` on every item, at most `limit` at a time. Failures are passed to `fn`'s own catch, never thrown. */
export async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]).catch(() => undefined);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
