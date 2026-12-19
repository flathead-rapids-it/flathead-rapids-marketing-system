// The Reel maker's state outside React: which step is in the URL, and the draft kept on this device so Back or a reload never loses the picks.
// Pure functions over a Storage-like object, so Jest can cover them.

import type { Asset, AudioTrack } from './api';
import type { BeatClip } from './beat-grid';
import type { Crop, Motion, Photo } from './reels';
import type { FramesMove } from './reel-frames';
import type { Overlay } from './reel-overlays';
import type { LookName, PhotoLooks } from './reel-look';

export type Step = 'music' | 'media' | 'timing' | 'render';
export const STEP_ORDER: Step[] = ['music', 'media', 'timing', 'render'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where to bring a finished Reel. For a media item of an Objective: `objective` is true, `campaign` holds the objective id
 * and `post` the item id (the same two fields keep the maker's code unchanged). For the old campaign posts `objective` is absent.
 */
export type ReelReturn = { campaign: string; post: string; objective?: boolean };

/**
 * `?objective=<id>&item=<id>` (an Objective's post) or the old `?campaign=<id>&post=<id>` on the maker or the Reel page.
 * Both ids must be UUIDs, else null (no return trip). The old pair is still read for one release so shared links keep working.
 */
export function parseReturn(search: string): ReelReturn | null {
  const p = new URLSearchParams(search);
  const objective = p.get('objective');
  const item = p.get('item');
  if (objective && item && UUID.test(objective) && UUID.test(item)) return { campaign: objective.toLowerCase(), post: item.toLowerCase(), objective: true };
  const campaign = p.get('campaign');
  const post = p.get('post');
  return campaign && post && UUID.test(campaign) && UUID.test(post) ? { campaign: campaign.toLowerCase(), post: post.toLowerCase() } : null;
}

/** The return params to add to the next address, with a leading &. Empty when there is no return trip. */
export const returnQuery = (ret: ReelReturn | null): string =>
  ret ? (ret.objective ? `&objective=${ret.campaign}&item=${ret.post}` : `&campaign=${ret.campaign}&post=${ret.post}`) : '';

/** The screen to land on after the Reel is attached: the post of the Objective, or the old campaign screen. */
export const returnHref = (ret: ReelReturn): string =>
  ret.objective ? `/objectives/?id=${ret.campaign}&tab=posts&item=${ret.post}` : `/campaigns/?id=${ret.campaign}${ret.post === ret.campaign ? '' : `&post=${ret.post}`}`;

/** A Reel takes about a minute to make (the Reel page says so). The estimate never goes below 1 minute. */
export const REEL_USUAL_MS = 60_000;

/** Whole minutes until a Reel that was started at `createdAt` is probably ready: at least 1. */
export function readyInMinutes(createdAt: string | null | undefined, now = Date.now()): number {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  const left = Number.isFinite(t) ? REEL_USUAL_MS - (now - t) : REEL_USUAL_MS;
  return Math.max(1, Math.ceil(left / 60_000));
}

/** The line under a disabled "Use this Reel" while the Reel is made. */
export const waitingText = (minutes: number): string =>
  `Ready in about ${minutes} min. Keep this tab open: the Reel is added to the post by itself when it is ready.`;

/** The call that puts a Reel on a post of an Objective. `confirm` allows a hidden Reel or one the objective already holds. */
export const objectiveReelPath = (objectiveId: string, itemId: string, confirm: boolean): string =>
  `/campaigns/v1/objectives/${encodeURIComponent(objectiveId)}/items/${encodeURIComponent(itemId)}/reel${confirm ? '?confirm=1' : ''}`;

/**
 * What to do after the planner refuses a Reel. `wait`: it is still being made, ask again later. `confirm`: ask the person, then call again with confirm.
 * `gone`: the post is deleted or no longer a draft, so choose another. `stop`: show the text. Never a raw status line.
 */
export type AttachProblem = { kind: 'wait' | 'confirm' | 'gone' | 'stop'; text: string };

export function attachProblem(e: unknown): AttachProblem {
  const x = e as { status?: number; code?: string; message?: string } | null;
  const status = x?.status ?? 0;
  const msg = typeof x?.message === 'string' ? x.message : '';
  switch (x?.code) {
    case 'REEL_NOT_READY': return { kind: 'wait', text: 'The Reel is still being made.' };
    case 'REEL_FAILED': return { kind: 'stop', text: 'This Reel could not be made, so it cannot be added. Duplicate it to try again.' };
    case 'REEL_MISSING': return { kind: 'stop', text: 'This Reel is gone. Choose another Reel.' };
    case 'REEL_HIDDEN': return { kind: 'confirm', text: 'This Reel is hidden from the library. It still posts fine. Use it anyway?' };
    case 'REEL_DUPLICATE_IN_OBJECTIVE': return { kind: 'confirm', text: 'This objective already has this Reel in another post. Use it again?' };
    case 'STALE': return { kind: 'stop', text: 'Someone changed the post a moment ago. Try again.' };
    case 'INVALID_STATE': return { kind: 'gone', text: 'That post is no longer a draft, so its Reel cannot change. Choose another objective for this Reel.' };
    case 'REEL_INVALID': return { kind: 'stop', text: msg || 'This Reel does not fit a post.' };
    case 'STUDIO_ERROR': return { kind: 'stop', text: 'The Reel library did not answer. Try again in a minute.' };
    case 'FORBIDDEN': return { kind: 'stop', text: 'Your role cannot change posts.' };
  }
  if (status === 404) return { kind: 'gone', text: msg.startsWith('Objective') ? 'That objective was deleted. Choose another one.' : 'That post was deleted. Choose another objective for this Reel.' };
  if (status === 400) return { kind: 'wait', text: 'The post cannot take the Reel yet.' };
  if (status === 403) return { kind: 'stop', text: 'Your role cannot change posts.' };
  return { kind: 'stop', text: status === 0 || status >= 500 || !msg ? msg || 'Could not add the Reel to the post. Try again.' : msg };
}

/** What a person can type to find an objective: its name, goal or ID. */
export const objectiveMatches = (o: { id: string; name: string; goal_statement?: string | null }, q: string): boolean => {
  const t = q.trim().toLowerCase();
  return !t || o.name.toLowerCase().includes(t) || (o.goal_statement ?? '').toLowerCase().includes(t) || o.id.toLowerCase().includes(t);
};

/** True while looking at the post `itemId` (its address holds `item=`), so a late focus never lands on another page. */
const onPost = (loc: { search: string }, itemId: string) => new URLSearchParams(loc.search).get('item') === itemId;

/**
 * After landing on a post, put the cursor in its caption box. The post screen loads its own data, so this looks every 150 ms for up to 8 s,
 * then gives up. Does nothing if the person already clicked into a field. Returns a stop function.
 * shortcut: finds the box by `[data-caption]`, else the first text area of the page; use the first when the post screen sets that attribute.
 */
export function focusCaptionSoon(doc: Document, loc: { search: string }, itemId: string, tries = 53, every = 150): () => void {
  let n = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    // The address changes a moment after router.push, so "not there yet" is a reason to look again, not to stop.
    if (onPost(loc, itemId)) {
      if (doc.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement.tagName)) return;
      const box = doc.querySelector<HTMLTextAreaElement>('[data-caption]') ?? doc.querySelector<HTMLTextAreaElement>('main textarea');
      if (box && !box.disabled) return box.focus();
    }
    if (++n < tries) timer = setTimeout(look, every);
  };
  timer = setTimeout(look, every);
  return () => timer && clearTimeout(timer);
}

/** The step named in `?step=`, or null when absent or unknown. */
export function parseStep(v: string | null | undefined): Step | null {
  return STEP_ORDER.includes(v as Step) ? (v as Step) : null;
}

/** The timeline view kept in the address: `?clip=<photo id>&t=<playhead ms>&zoom=<px per second>`. Each part is null when absent or not usable. */
export type TimelineView = { clip: string | null; t: number | null; zoom: number | null; panel: 'motion' | null };

/** Reads `clip`, `t`, `zoom` and `panel` (only 'motion') from a search string. A hand-typed odd value gives null for that part, never a throw. */
export function parseView(search: string): TimelineView {
  const p = new URLSearchParams(search);
  const clip = p.get('clip');
  const num = (name: string, min: number, max: number) => {
    const raw = p.get(name);
    const n = raw && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  return { clip: clip && /^[\w-]{1,64}$/.test(clip) ? clip : null, t: num('t', 0, 600_000), zoom: num('zoom', 20, 3000), panel: p.get('panel') === 'motion' ? 'motion' : null };
}

/** What the maker has, to know which steps can be opened. */
export type Have = { kind: 'slideshow' | 'video'; photosReady: boolean; hasVideo: boolean };

/** The furthest step up to `want` that the picks allow. Timing needs prepared photos (or a video); Make needs Timing. */
export function reachableStep(want: Step, have: Have): Step {
  const timingOk = have.kind === 'video' ? have.hasVideo : have.photosReady;
  const i = STEP_ORDER.indexOf(want);
  if (i >= 2 && !timingOk) return 'media';
  return want;
}

/** Everything needed to rebuild the maker. Photos are in play order; `clips` (beat mode) or `photoMs` (seconds mode) set the timing. */
export type ReelDraft = {
  v: 1;
  savedAt: number;
  step: Step;
  kind: 'slideshow' | 'video';
  track: AudioTrack | null;
  pickedPhotos: Asset[];
  pickedVideo: Asset[];
  photos: Photo[];
  clips: BeatClip[] | null;
  photoMs: number[] | null;
  motion: Motion;
  fadeMs: number;
  crops: Record<string, Crop>;
  /** Per-photo zoom, pan and ease, by photo ID. Drafts saved before this have none. */
  frames?: Record<string, FramesMove>;
  /** Stamps, text, logos and frames, in Reel time. Drafts saved before this have none. */
  overlays?: Overlay[];
  /** The Reel's colour look and a look per photo (by photo ID). Drafts saved before this have none. */
  look?: LookName;
  looks?: PhotoLooks;
  title: string;
  musicVol: number;
  origVol: number;
  /** Set once a Reel was made from this draft (its render ID): it is then not offered back as unfinished. */
  madeId?: string;
  /** The photo that was selected on the timeline and the playhead (Reel ms), so a draft opened on another device lands in the same place. */
  clip?: string;
  t?: number;
};

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export const DRAFT_PREFIX = 'frys:reel-draft:';
/** Drafts older than this are dropped. */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 3600_000;
/** At most this many drafts are kept on one device; the oldest go first. */
export const DRAFT_KEEP = 5;

/** A short random ID for `?draft=`: 8 letters and digits. */
export function newDraftId(rand: () => number = Math.random): string {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += abc[Math.floor(rand() * abc.length)];
  return s;
}

/** Only IDs this page makes are read back, so a hand-typed `?draft=` cannot pick an odd storage key. */
export const validDraftId = (id: string | null | undefined): id is string => typeof id === 'string' && /^[a-z0-9]{8}$/.test(id);

function isDraft(x: unknown): x is ReelDraft {
  const d = x as ReelDraft;
  return !!d && d.v === 1 && typeof d.savedAt === 'number' && parseStep(d.step) !== null && Array.isArray(d.photos) && Array.isArray(d.pickedPhotos) && Array.isArray(d.pickedVideo);
}

/** A draft that came from the server, or null when it is not one. No age limit: server drafts stay until someone deletes them. */
export const asDraft = (x: unknown): ReelDraft | null => (isDraft(x) ? x : null);

/** The saved draft, or null when there is none, it is broken, or it is too old. */
export function loadDraft(store: Store, id: string, now = Date.now()): ReelDraft | null {
  if (!validDraftId(id)) return null;
  try {
    const d = JSON.parse(store.getItem(DRAFT_PREFIX + id) ?? 'null');
    return isDraft(d) && now - d.savedAt <= DRAFT_MAX_AGE_MS ? d : null;
  } catch {
    return null;
  }
}

/** All drafts on this device, newest first, as [id, draft]. */
export function listDrafts(store: Store, now = Date.now()): [string, ReelDraft][] {
  const out: [string, ReelDraft][] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k?.startsWith(DRAFT_PREFIX)) continue;
    const id = k.slice(DRAFT_PREFIX.length);
    const d = loadDraft(store, id, now);
    if (d) out.push([id, d]);
  }
  return out.sort((a, b) => b[1].savedAt - a[1].savedAt);
}

/** Saves the draft and drops old or extra ones. False when the browser refused (private mode, storage full). */
export function saveDraft(store: Store, id: string, d: ReelDraft, now = Date.now()): boolean {
  if (!validDraftId(id)) return false;
  try {
    store.setItem(DRAFT_PREFIX + id, JSON.stringify(d));
  } catch {
    return false;
  }
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(DRAFT_PREFIX)) keys.push(k);
  }
  const keep = new Set(listDrafts(store, now).slice(0, DRAFT_KEEP).map(([k]) => DRAFT_PREFIX + k));
  for (const k of keys) if (!keep.has(k)) store.removeItem(k);
  return true;
}

export const dropDraft = (store: Store, id: string) => validDraftId(id) && store.removeItem(DRAFT_PREFIX + id);

/** True when the draft has something worth offering back: a song or at least one pick. */
export const draftHasPicks = (d: Pick<ReelDraft, 'track' | 'pickedPhotos' | 'pickedVideo'>) => !!d.track || d.pickedPhotos.length > 0 || d.pickedVideo.length > 0;

/** "2 min ago", "3 h ago", "yesterday": when a draft was saved. */
export function savedAgo(savedAt: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - savedAt) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return h < 48 ? 'yesterday' : `${Math.round(h / 24)} days ago`;
}
