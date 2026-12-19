// Helpers for the campaign image picker: which photos have post images, and plain error text.

import { ApiError, type Variant } from './api';
import { PRESET_LABEL, PRESET_ORDER } from './crop';

/** Only finished post images can go in a campaign, shown in the usual size order. */
export function usableVariants(list: Variant[]): Variant[] {
  return list.filter((v) => v.status === 'complete').sort((a, b) => PRESET_ORDER.indexOf(a.preset) - PRESET_ORDER.indexOf(b.preset));
}

/** Shown instead of the Story box when the post goes to Instagram. The server refuses it too (INSTAGRAM_RATIO). */
export const STORY_BLOCKED_TEXT =
  'Instagram feed photos need 4:5 to 1.91:1. 1080x1920 is for Reels and Stories, which this system cannot post yet. For tall images, use the Reels maker.';

/** The Story crop (1080x1920) cannot go to an Instagram feed post. Facebook-only posts may use it. */
export const storyBlocked = (preset: Variant['preset'], targets: readonly string[]): boolean => preset === 'story' && targets.includes('instagram');

/** Which crop to pick for a feed photo. */
export const FEED_CROP_HINT = 'For Instagram feed photos pick Instagram portrait (4:5) or Square. For Facebook any crop works.';

/** Plain words for a failed "Create post images" call. */
export function createErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 422) return 'Only photos approved by moderation can be used.';
    if (e.status === 504 || e.status === 502 || e.status === 503) return 'That took too long. Please try again.';
    return e.message || 'Could not create post images. Please try again.';
  }
  return 'Could not create post images. Check your connection and try again.';
}

/** Photos per page in the post photo picker. */
export const PHOTO_PAGE = 20;

/** Query for one page of photos. `q` is the search text; the cursor comes from the last page. */
export function photoQuery(q: string, cursor?: string | null): string {
  const p = new URLSearchParams();
  if (q.trim()) p.set('q', q.trim().slice(0, 100));
  p.set('media_type', 'photo');
  p.set('date_by', 'taken');
  p.set('limit', String(PHOTO_PAGE));
  if (cursor) p.set('cursor', cursor);
  return p.toString();
}

/** Adds a page, skipping photos already shown, and never lets one page exceed the cap. */
export function addPage<T extends { id: string }>(have: T[], page: T[]): T[] {
  const seen = new Set(have.map((x) => x.id));
  return [...have, ...page.slice(0, PHOTO_PAGE).filter((x) => !seen.has(x.id))];
}

/** Ratio text for each crop, shown next to its name. */
export const PRESET_RATIO: Record<Variant['preset'], string> = { facebook_feed: '1.91:1', square: '1:1', ig_portrait: '4:5', story: '9:16' };

/** Name and ratio, for example "Instagram portrait (4:5)". */
export const cropName = (preset: Variant['preset']): string => `${PRESET_LABEL[preset]} (${PRESET_RATIO[preset]})`;

/** Why this crop cannot be used for these channels, or null when it can. */
export const cropBlockedReason = (preset: Variant['preset'], channels: readonly string[]): string | null => (storyBlocked(preset, channels) ? STORY_BLOCKED_TEXT : null);

/**
 * The crop used without a second step. Instagram needs 4:5 (it also fits Facebook), so any post that goes to Instagram gets Instagram portrait.
 * A Facebook-only post gets the wide Facebook crop. If that crop is missing, the next allowed one in size order is used.
 */
export function pickCrop(variants: Variant[], channels: readonly string[]): Variant | null {
  const want: Variant['preset'] = channels.includes('instagram') ? 'ig_portrait' : 'facebook_feed';
  const ok = usableVariants(variants).filter((v) => !storyBlocked(v.preset, channels));
  return ok.find((v) => v.preset === want) ?? ok.find((v) => v.preset === 'square') ?? ok[0] ?? null;
}

/** The line shown before the click: what the post will get. */
export function autoCropLine(channels: readonly string[]): string {
  if (channels.includes('instagram')) return `This post goes to Instagram, so the photo is cropped to ${cropName('ig_portrait')}. It also fits Facebook.`;
  if (channels.includes('facebook')) return `This post goes to Facebook only, so the photo is cropped to ${cropName('facebook_feed')}. You can pick another crop.`;
  return `No channel is chosen yet. The photo is cropped to ${cropName('facebook_feed')}. You can pick another crop.`;
}

/** What to say when the list is empty (or null when it is not). */
export function photosEmptyText(shown: number, hasMore: boolean, searching: boolean): string | null {
  if (shown > 0 || hasMore) return null;
  return searching ? 'No photos match that search. Try fewer words.' : 'The Library has no photos yet. Upload some in the Library first.';
}

/** Runs `fn` on every item, at most `limit` at a time. Failures are passed to `fn`'s own catch, never thrown. */
export async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]).catch(() => undefined);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
