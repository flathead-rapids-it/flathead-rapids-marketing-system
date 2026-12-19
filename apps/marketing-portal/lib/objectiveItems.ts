// The posts list and the Add post flow of one objective. Pure helpers (no network, no React) so they test in node.
// Screens: components/objective/ItemsTab.tsx and AddItem.tsx.

import type { Channel, Item, ItemKind, ItemReel, ObjectiveStatus } from './objectives';
import { objErrorText } from './objectives';

/** ?add=image or ?add=reel opens the add form. Anything else (including the old add=1) is the list. */
export function parseAdd(v: string | null | undefined): ItemKind | null {
  return v === 'image' || v === 'reel' ? v : null;
}

export const isClosed = (status: ObjectiveStatus): boolean => status === 'ended' || status === 'archived';

/** The empty Posts tab, by who is looking and how the objective stands. */
export function emptyText(o: { status: ObjectiveStatus; canWrite: boolean }): string {
  if (o.status === 'ended') return 'This objective has ended. It has no posts.';
  if (o.status === 'archived') return 'This objective is archived. It has no posts.';
  if (!o.canWrite) return 'No posts yet. People who can edit add them here.';
  if (o.status === 'paused') return 'No posts yet. This objective is paused, but you can still add posts.';
  return 'No posts yet. Add the first one: pick a Reel or a photo, then write the caption.';
}

/** The line above the list when nobody can change the posts any more. Null when they can. */
export function closedLine(status: ObjectiveStatus): string | null {
  return status === 'ended' ? 'This objective has ended. Posts are view only.' : status === 'archived' ? 'This objective is archived. Posts are view only.' : null;
}

type NeedsInput = { kind: ItemKind; caption: string; channels: Channel[]; hasMedia: boolean };

/** What a post still lacks before it can be sent. Same three reasons as the server's incompleteReasons (item-store.ts). */
export function needsOf(p: NeedsInput): string[] {
  const out: string[] = [];
  if (!p.hasMedia) out.push(p.kind === 'reel' ? 'a Reel' : 'a photo');
  if (!p.caption.trim()) out.push('a caption');
  if (!p.channels.length) out.push('a channel');
  return out;
}

/** "Needs a Reel", "Needs a photo and a caption", "Needs a Reel, a caption and a channel". Empty when complete. */
export function needsLine(p: NeedsInput): string {
  const n = needsOf(p);
  if (!n.length) return '';
  return `Needs ${n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0]}`;
}

export const itemHasMedia = (i: Pick<Item, 'kind' | 'assets' | 'reel'>): boolean => (i.kind === 'reel' ? !!i.reel : i.assets.length > 0);
const needsInput = (i: Item): NeedsInput => ({ kind: i.kind, caption: i.caption, channels: i.channels, hasMedia: itemHasMedia(i) });

/** State words for the Reel on a post. Null when the server did not send a state (older server) or all is well and quiet. */
export function reelHint(r: ItemReel | null | undefined): { text: string; short: string; tone: 'ok' | 'wait' | 'bad' | 'quiet' } | null {
  if (!r) return null;
  if (r.missing || r.state === 'missing') return { text: 'Reel is gone', short: 'Gone', tone: 'bad' };
  if (r.state === 'failed') return { text: 'Reel failed to make', short: 'Failed', tone: 'bad' };
  if (r.state === 'making') return { text: 'Reel is being made', short: 'Making', tone: 'wait' };
  if (r.hidden) return { text: 'Reel hidden from the library', short: 'Hidden', tone: 'quiet' };
  if (r.state === 'ready') return { text: 'Reel ready', short: 'Ready', tone: 'ok' };
  return null;
}

/** Why "Send for approval" is off for this post, in plain words. Null when it can be sent. */
export function sendReason(i: Item): string | null {
  const line = needsLine(needsInput(i));
  if (line) return line;
  if (i.kind === 'reel' && (i.reel?.missing || i.reel?.state === 'missing')) return 'The Reel is gone. Choose another.';
  if (i.kind === 'reel' && i.reel?.state === 'failed') return 'The Reel failed to make. Choose another.';
  return null;
}

/** One row of the list. */
export type RowView = {
  needs: string;
  reel: ReturnType<typeof reelHint>;
  /** The Send button shows on drafts only. */
  showSend: boolean;
  sendReason: string | null;
  /** The Reel to look up a poster for, or null. */
  posterOf: string | null;
};

export function rowView(i: Item): RowView {
  return {
    needs: i.state === 'draft' || i.state === 'rejected' ? needsLine(needsInput(i)) : '',
    reel: i.kind === 'reel' ? reelHint(i.reel) : null,
    showSend: i.state === 'draft',
    sendReason: sendReason(i),
    posterOf: i.kind === 'reel' && i.reel && !i.reel.missing ? i.reel.render_id : null,
  };
}

/** Studio takes 1 to 50 ids in one list call. */
export const POSTER_BATCH = 50;

/** The Studio list calls that fetch the posters of these Reels. Duplicates and empties are dropped. */
export function posterQueries(ids: (string | null | undefined)[]): string[] {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const out: string[] = [];
  for (let k = 0; k < uniq.length; k += POSTER_BATCH) {
    const part = uniq.slice(k, k + POSTER_BATCH);
    out.push(`/studio/v1/reels?limit=${part.length}&ids=${part.map(encodeURIComponent).join(',')}`);
  }
  return out;
}

// ---- add flow --------------------------------------------------------------------------------

export type AddMedia = { type: 'reel'; renderId: string } | { type: 'photo'; variantId: string } | null;
export type AddInput = { kind: ItemKind; channels: Channel[]; caption: string; link: string; media: AddMedia };
type AddApi = {
  createItem: (objectiveId: string, body: object) => Promise<Item>;
  setReel: (objectiveId: string, itemId: string, renderId: string) => Promise<unknown>;
  addPhoto: (objectiveId: string, itemId: string, variantId: string) => Promise<unknown>;
};

/** What the add flow gives back. `error` is set when the post was made but the media did not attach: the screen then opens the post and shows the error. */
export type AddResult = { item: Item; error: string | null; skipped: boolean };

/**
 * Makes the post, then attaches the media (a second call). If the first call fails it throws (nothing was made).
 * If the second fails the post exists as a draft, so the result carries the error and the post.
 */
export async function addPost(api: AddApi, objectiveId: string, f: AddInput): Promise<AddResult> {
  const item = await api.createItem(objectiveId, { kind: f.kind, channels: f.channels, caption: f.caption, link_url: f.link.trim() || undefined });
  if (!f.media) return { item, error: null, skipped: true };
  try {
    if (f.media.type === 'reel') await api.setReel(objectiveId, item.id, f.media.renderId);
    else await api.addPhoto(objectiveId, item.id, f.media.variantId);
    return { item, error: null, skipped: false };
  } catch (e) {
    const what = f.media.type === 'reel' ? 'the Reel' : 'the photo';
    return { item, error: `The post was added, but ${what} could not be attached. ${objErrorText(e, 'Please try again.')}`, skipped: false };
  }
}

/** Where "Make a new Reel" goes from the add form. The maker needs a post to return to, so it starts plain. */
export const MAKE_REEL_HREF = '/reels/new/';

/** ?pick= on the add form, same words as the post screen: reel or photo. The old ?pick=image still counts as the photo picker. */
export const pickValueOf = (kind: ItemKind): 'reel' | 'photo' => (kind === 'reel' ? 'reel' : 'photo');
export const isPickingMedia = (pick: string | null | undefined, kind: ItemKind): boolean => pick === pickValueOf(kind) || (kind === 'image' && pick === 'image');

/** The add form's unsaved text is kept under this id (see lib/autosave) when the form closes with text in it. */
export const addBackupId = (objectiveId: string): string => `add:${objectiveId}`;
