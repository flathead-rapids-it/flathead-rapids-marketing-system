// Logic for the moderation screen, kept apart from React so it is easy to test.
import { dismissToast, pushToast } from './toast';

export type Level = 'high' | 'medium' | 'low';

const num = (v: string | number | null | undefined) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

export type ScoreSource = {
  score_explicit: string | number | null;
  score_violence: string | number | null;
  score_hate: string | number | null;
};

/** The three AI scores (0-100), named for people. */
export function scoresOf(item: ScoreSource) {
  return [
    { label: 'Nudity', value: num(item.score_explicit) },
    { label: 'Violence', value: num(item.score_violence) },
    { label: 'Hate symbols', value: num(item.score_hate) },
  ];
}

/** Only the scores above exactly 0. A small score such as 0.4 stays. */
export function flagsOf(item: ScoreSource) {
  return scoresOf(item).filter((s) => s.value > 0);
}

/** A score as text. A non-zero score under 0.5 reads "<1%", never "0%". */
export function percent(value: number): string {
  return value > 0 && Math.round(value) === 0 ? '<1%' : `${Math.round(value)}%`;
}

/** Next selection for the select-all control: all loaded items, or none when all are already selected. */
export function toggleAll(items: { id: string }[], selected: Set<string>): Set<string> {
  const all = items.length > 0 && items.every((i) => selected.has(i.id));
  return all ? new Set() : new Set(items.map((i) => i.id));
}

/** 'all', 'some' or 'none' of the loaded items are selected. */
export function selectState(items: { id: string }[], selected: Set<string>): 'all' | 'some' | 'none' {
  const n = items.filter((i) => selected.has(i.id)).length;
  return n === 0 ? 'none' : n === items.length ? 'all' : 'some';
}

/** True when no AI score exists: the file type or size could not be screened. A person must decide. */
export function isUnscreened(item: ScoreSource) {
  return item.score_explicit == null && item.score_violence == null && item.score_hate == null;
}

/** How worried to be. Same cut-offs as the guard service: 90+ auto-rejects, 50+ needs review. */
export function levelOf(score: number): Level {
  if (score >= 90) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

/** The worst of the three scores. */
export function topScore(item: ScoreSource) {
  return scoresOf(item).reduce((top, s) => (s.value > top.value ? s : top));
}

export type Key = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };

export type Action = 'next' | 'prev' | 'approve' | 'reject' | 'toggle' | 'toggleAll' | null;

/**
 * Keyboard shortcuts: arrows or j/k move, a approves, r rejects, x selects, Shift+X selects all loaded.
 * Ignored while typing or with a modifier, so Ctrl+R still reloads the page.
 */
export function actionFor(e: Key, typing: boolean): Action {
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'ArrowDown':
    case 'j':
      return 'next';
    case 'ArrowUp':
    case 'k':
      return 'prev';
    case 'a':
    case 'A':
      return 'approve';
    case 'r':
    case 'R':
      return 'reject';
    case 'x':
      return 'toggle';
    case 'X':
      return 'toggleAll';
    default:
      return null;
  }
}

/** Moves the cursor, staying inside the list. */
export function move(index: number, length: number, step: 1 | -1): number {
  if (length === 0) return 0;
  return Math.min(Math.max(index + step, 0), length - 1);
}

/** After items leave the queue, keeps the cursor on a sensible neighbour. */
export function afterRemoval<T extends { id: string }>(items: T[], removed: Set<string>, currentId: string | undefined) {
  const left = items.filter((i) => !removed.has(i.id));
  if (!currentId || left.length === 0) return { items: left, index: 0 };
  const stillThere = left.findIndex((i) => i.id === currentId);
  if (stillThere >= 0) return { items: left, index: stillThere };
  // Current item went away: land on the next one that remains, else the last.
  const oldIndex = items.findIndex((i) => i.id === currentId);
  const next = items.slice(oldIndex + 1).find((i) => !removed.has(i.id));
  return { items: left, index: next ? left.indexOf(next) : left.length - 1 };
}

/** The item a `?item=` link points at. With no link the first item is open. -1 means it is not in the queue. */
export function indexForItem(items: { id: string }[], id: string | null): number {
  if (!id) return items.length ? 0 : -1;
  return items.findIndex((i) => i.id === id);
}


// ---- Undo hold (UX PR-2) ----
// Approve and Reject leave the screen at once, but the server call waits 8 s behind a toast with Undo.
// Safe by design: if the tab closes or the phone is offline inside the hold, nothing is sent, and the
// photo is still in the queue next time. Reject deletes the file, so it is never sent early.
// shortcut: the held set lives in module memory; a full page reload clears it (the held items then
// simply come back, undecided). Upgrade only if a durable hold is ever needed.
const held = new Set<string>();
let unloadOn = false;

const warnOnLeave = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = '';
};

function syncUnload() {
  if (typeof window === 'undefined') return;
  const want = held.size > 0;
  if (want && !unloadOn) window.addEventListener('beforeunload', warnOnLeave);
  if (!want && unloadOn) window.removeEventListener('beforeunload', warnOnLeave);
  unloadOn = want;
}

export const isHeld = (id: string) => held.has(id);
export const heldCount = () => held.size;
export function holdIds(ids: string[]) {
  ids.forEach((i) => held.add(i));
  syncUnload();
}
export function releaseIds(ids: string[]) {
  ids.forEach((i) => held.delete(i));
  syncUnload();
}
/** The queue as the server sent it, minus items waiting in an undo hold (a refresh must not bring them back). */
export const withoutHeld = <T extends { id: string }>(items: T[]): T[] => items.filter((i) => !held.has(i.id));

export type Restore<T> = { item: T; index: number };

/** Takes ids out of the list. `restore` remembers each item and its place, in list order. */
export function holdDecision<T extends { id: string }>(items: T[], ids: string[]) {
  const set = new Set(ids);
  const restore: Restore<T>[] = [];
  items.forEach((item, index) => {
    if (set.has(item.id)) restore.push({ item, index });
  });
  return { remaining: items.filter((i) => !set.has(i.id)), restore };
}

/** Puts held items back at their old places (clamped), skipping any already present. */
export function restoreItems<T extends { id: string }>(items: T[], restore: Restore<T>[]): T[] {
  const out = [...items];
  for (const { item, index } of restore) {
    if (out.some((i) => i.id === item.id)) continue;
    out.splice(Math.min(index, out.length), 0, item);
  }
  return out;
}

export type Settled = { done: Set<string>; failed: string[]; failure: string | null };

/**
 * Starts the hold. After 8 s (never after Undo) the server is called once per id, one at a time.
 * 404 counts as done (someone else decided it). Failed ids come back through onSettled.
 */
export function scheduleDecision(o: {
  ids: string[];
  text: string;
  call: (id: string) => Promise<unknown>;
  isGone: (e: unknown) => boolean;
  errorText: (e: unknown) => string;
  onUndo: () => void;
  onSettled: (r: Settled) => void;
}) {
  holdIds(o.ids);
  pushToast({
    text: o.text,
    undo: {
      onUndo: () => {
        releaseIds(o.ids);
        o.onUndo();
      },
    },
    onExpire: async () => {
      const done = new Set<string>();
      const failed: string[] = [];
      let failure: string | null = null;
      let saving: number | null = null;
      for (let i = 0; i < o.ids.length; i++) {
        if (o.ids.length > 1) {
          if (saving !== null) dismissToast(saving);
          saving = pushToast({ text: `Saving ${i + 1} of ${o.ids.length}…`, persist: true });
        }
        try {
          await o.call(o.ids[i]);
          done.add(o.ids[i]);
        } catch (e) {
          if (o.isGone(e)) done.add(o.ids[i]);
          else {
            failed.push(o.ids[i]);
            failure = o.errorText(e);
          }
        }
      }
      if (saving !== null) dismissToast(saving);
      releaseIds(o.ids);
      o.onSettled({ done, failed, failure });
      if (failure) pushToast({ text: `${failed.length} not saved: ${failure}`, ms: 8000 });
    },
  });
}
