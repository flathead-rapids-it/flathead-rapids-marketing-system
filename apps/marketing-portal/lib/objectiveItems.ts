// The posts list and the Add post flow of one objective. Pure helpers (no network, no React) so they test in node.
// Screens: components/objective/ItemsTab.tsx and AddItem.tsx.

import type { Channel, Item, ItemKind, ItemReel, ItemState, ObjectiveStatus } from './objectives';
import { CHANNEL_LABEL, ITEM_STATE_LABEL, KIND_LABEL, objErrorText } from './objectives';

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

// ---- the Posts list: search, filter chips, sort and paging (all on the loaded posts) -----------
// The items call returns every post of the objective in one answer, so these run in the browser.
// shortcut: no server paging; fine to a few thousand posts, then add limit/offset to the items list route.
// Address parts: ?pq search, ?pf chips (comma list), ?ps sort, ?pn pages shown.

export const POSTS_PAGE = 20;
const MAX_PAGES = 100;

export type PostSort = '' | 'new' | 'old' | 'attn';
export const POST_SORTS: { value: PostSort; label: string }[] = [
  { value: '', label: 'Plan order' }, { value: 'new', label: 'Newest first' }, { value: 'old', label: 'Oldest first' }, { value: 'attn', label: 'Needs work first' },
];
export const parsePostSort = (raw: string | null | undefined): PostSort => (POST_SORTS.some((s) => s.value === raw) ? (raw as PostSort) : '');

/** Chip words in ?pf. A state, a channel, "nomedia" (no photo or Reel yet) or "reelbad" (the Reel failed or is gone). */
export const STATE_CHIPS: ItemState[] = ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'removed'];
export const CHANNEL_CHIPS: Channel[] = ['facebook', 'instagram'];
export const PLAIN_CHIPS = [{ token: 'nomedia', label: 'Needs media' }, { token: 'reelbad', label: 'Reel problem' }] as const;
const ALL_TOKENS: string[] = [...STATE_CHIPS, ...CHANNEL_CHIPS, ...PLAIN_CHIPS.map((c) => c.token)];

export type PostFilter = { states: ItemState[]; channels: Channel[]; noMedia: boolean; reelBad: boolean };

/** The chips named in ?pf, in a fixed order. Unknown words are dropped. */
export function parseChips(raw: string | null | undefined): string[] {
  const have = new Set((raw ?? '').split(',').map((s) => s.trim()));
  return ALL_TOKENS.filter((t) => have.has(t));
}
export function parseFilter(raw: string | null | undefined): PostFilter {
  const c = parseChips(raw);
  return { states: STATE_CHIPS.filter((s) => c.includes(s)), channels: CHANNEL_CHIPS.filter((s) => c.includes(s)), noMedia: c.includes('nomedia'), reelBad: c.includes('reelbad') };
}
/** ?pf after pressing one chip. Null (no param) when no chip is left. */
export function toggleChip(raw: string | null | undefined, token: string): string | null {
  const c = parseChips(raw);
  const next = c.includes(token) ? c.filter((t) => t !== token) : [...c, token];
  return ALL_TOKENS.filter((t) => next.includes(t)).join(',') || null;
}

const reelBroken = (i: Item): boolean => i.kind === 'reel' && !!i.reel && (i.reel.missing === true || i.reel.state === 'missing' || i.reel.state === 'failed');

/** Words a search looks at: the caption, the ID (whole or its short end), the kind, state and channel names. */
export function matchesPost(i: Item, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [i.caption, i.id, KIND_LABEL[i.kind], ITEM_STATE_LABEL[i.state], ...i.channels.map((c) => CHANNEL_LABEL[c])];
  return hay.some((v) => (v ?? '').toLowerCase().includes(q));
}

/** Within a group a post matches any chip; across groups it must match each group that has a chip. */
export function matchesFilter(i: Item, f: PostFilter): boolean {
  if (f.states.length && !f.states.includes(i.state)) return false;
  if (f.channels.length && !i.channels.some((c) => f.channels.includes(c))) return false;
  if (f.noMedia && itemHasMedia(i)) return false;
  if (f.reelBad && !reelBroken(i)) return false;
  return true;
}

const ATTN_RANK: Record<ItemState, number> = { rejected: 1, draft: 3, pending_approval: 4, approved: 5, posted: 6, removed: 7 };
function attention(i: Item): number {
  if (i.state !== 'removed' && i.state !== 'posted' && reelBroken(i)) return 0;
  if ((i.state === 'draft' || i.state === 'rejected') && needsOf(needsInput(i)).length) return 2;
  return ATTN_RANK[i.state] + 2;
}

export function sortPosts(items: Item[], sort: PostSort): Item[] {
  if (!sort) return items;
  const at = (i: Item) => Date.parse(i.created_at) || 0;
  const idx = new Map(items.map((i, k) => [i.id, k]));
  const by = sort === 'new' ? (a: Item, b: Item) => at(b) - at(a) : sort === 'old' ? (a: Item, b: Item) => at(a) - at(b) : (a: Item, b: Item) => attention(a) - attention(b);
  return [...items].sort((a, b) => by(a, b) || (idx.get(a.id)! - idx.get(b.id)!));
}

/** Search, chips, then sort. */
export const listPosts = (items: Item[], query: string, chips: string | null | undefined, sort: PostSort): Item[] => {
  const f = parseFilter(chips);
  return sortPosts(items.filter((i) => matchesPost(i, query) && matchesFilter(i, f)), sort);
};

/** How many posts each chip would show (of all posts). */
export function chipCounts(items: Item[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ALL_TOKENS) out[t] = 0;
  for (const i of items) {
    out[i.state]++;
    for (const c of new Set(i.channels)) out[c]++;
    if (!itemHasMedia(i)) out.nomedia++;
    if (reelBroken(i)) out.reelbad++;
  }
  return out;
}

/** ?pn: how many pages of 20 are open. 1 when missing or not a number. */
export function parsePages(raw: string | null | undefined): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_PAGES) : 1;
}
export const shownCount = (pages: number, matching: number): number => Math.min(matching, pages * POSTS_PAGE);

/** The line above the list. */
export function postsCountText(shown: number, matching: number, total: number): string {
  const posts = (n: number) => `${n} post${n === 1 ? '' : 's'}`;
  if (total === 0) return 'No posts yet.';
  if (matching === 0) return `No match in ${posts(total)}`;
  if (matching < total) return `${matching} of ${total} match. Showing ${shown}.`;
  return shown < total ? `Showing ${shown} of ${posts(total)}` : posts(total);
}

/** True when the person narrowed the list (search or chips), so an empty answer means "no match" and not "no posts". */
export const isNarrowed = (query: string, chips: string | null | undefined): boolean => !!query.trim() || parseChips(chips).length > 0;
