// Toast store: messages, and "held actions" that run after a short hold unless the person taps Undo.
// Module-level on purpose: a held action outlives the page that made it (Next.js gives no pre-navigation
// hook), so the timer keeps running after a route change and the toast stays. Only sign-out flushes
// (call flushAll()).
//
//   pushToast({ text: 'Saved' })                                   plain message, 4 s
//   pushToast({ text: '3 rejected. Not saved yet.',                 held action, 8 s
//               undo: { onUndo: restore }, onExpire: commit })
//
// onExpire is the commit. It runs exactly once: on timeout, on flushAll(), on dismissToast(), or when the
// toast is pushed out by a 4th one. It never runs after Undo. While the browser looks offline the commit is
// skipped and retried when the network is back (the toast stays, Undo still works).
import { isOnline, subscribeNetwork } from './network';

export const MAX_TOASTS = 3;
export const DEFAULT_MS = 4000;
export const UNDO_MS = 8000;

export type ToastInput = {
  text: string;
  /** Hold time in ms. Default 8000 with Undo, 4000 without. */
  ms?: number;
  /** Adds an Undo button. onUndo runs once and cancels onExpire. */
  undo?: { label?: string; onUndo: () => void };
  /** The commit for a held action. Runs once, never after Undo. */
  onExpire?: () => void | Promise<void>;
  /** Stay until the person closes it or taps a button. No timer. Use for live actions. */
  persist?: boolean;
  /**
   * For a LIVE action that already happened (for example Pause): a button that reverses it.
   * onReverse runs once and closes the toast. Unlike undo there is no hold and no commit.
   */
  reverse?: { label?: string; onReverse: () => void };
};

export type Toast = {
  id: number;
  text: string;
  ms: number;
  undoLabel: string | null;
  reverseLabel: string | null;
  persist: boolean;
  /** True while a held action waits for the network. */
  waiting: boolean;
  paused: boolean;
  /** ms left at the last pause or resume (the countdown bar reads this). */
  remaining: number;
  /** Bumps on every resume so the countdown bar restarts from `remaining`. */
  tick: number;
};

type Entry = {
  view: Toast;
  input: ToastInput;
  timer: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  closed: boolean;
};

let entries: Entry[] = [];
let snapshot: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
let unsubNet: (() => void) | null = null;

function emit(): void {
  snapshot = entries.map((e) => e.view);
  listeners.forEach((l) => l());
}

function clear(e: Entry): void {
  if (e.timer) clearTimeout(e.timer);
  e.timer = null;
}

function remove(e: Entry): void {
  e.closed = true;
  clear(e);
  entries = entries.filter((x) => x !== e);
  if (!entries.some((x) => x.view.waiting) && unsubNet) {
    unsubNet();
    unsubNet = null;
  }
  emit();
}

/** Run the commit once and drop the toast. */
function commit(e: Entry): void {
  if (e.closed) return;
  remove(e);
  try {
    const r = e.input.onExpire?.();
    if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => undefined);
  } catch {
    // The caller owns its own error display; a throw must not break the queue.
  }
}

function onTimeout(e: Entry): void {
  e.timer = null;
  if (e.closed) return;
  if (e.input.onExpire && !isOnline()) {
    e.view = { ...e.view, waiting: true };
    if (!unsubNet) {
      unsubNet = subscribeNetwork(() => {
        if (!isOnline()) return;
        entries.filter((x) => x.view.waiting).forEach(commit);
      });
    }
    emit();
    return;
  }
  commit(e);
}

function start(e: Entry, ms: number): void {
  clear(e);
  e.startedAt = Date.now();
  e.view = { ...e.view, paused: false, remaining: ms, tick: e.view.tick + 1 };
  if (!e.input.persist) e.timer = setTimeout(() => onTimeout(e), ms);
}

export function pushToast(input: ToastInput): number {
  const ms = input.ms ?? (input.undo ? UNDO_MS : DEFAULT_MS);
  const e: Entry = {
    view: {
      id: nextId++,
      text: input.text,
      ms,
      undoLabel: input.undo ? (input.undo.label ?? 'Undo') : null,
      reverseLabel: input.reverse ? (input.reverse.label ?? 'Undo') : null,
      persist: !!input.persist,
      waiting: false,
      paused: false,
      remaining: ms,
      tick: 0,
    },
    input,
    timer: null,
    startedAt: 0,
    closed: false,
  };
  entries.push(e);
  // A 4th toast pushes the oldest out (a persistent one only when nothing else can go): its action is committed now (once), not dropped.
  while (entries.length > MAX_TOASTS) commit(entries.find((x) => x !== e && !x.input.persist) ?? entries[0]);
  start(e, ms);
  emit();
  return e.view.id;
}

function find(id: number): Entry | undefined {
  return entries.find((e) => e.view.id === id);
}

/** Undo button or Z key. Cancels the commit and runs onUndo. */
export function undoToast(id: number): void {
  const e = find(id);
  if (!e || e.closed || !e.input.undo) return;
  remove(e);
  e.input.undo.onUndo();
}

/** Reverse button: runs onReverse once and closes the toast. */
export function reverseToast(id: number): void {
  const e = find(id);
  if (!e || e.closed || !e.input.reverse) return;
  remove(e);
  e.input.reverse.onReverse();
}

/** Undo the newest toast that has an Undo. Returns false when there is none. */
export function undoLatest(): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].input.undo) {
      undoToast(entries[i].view.id);
      return true;
    }
  }
  return false;
}

/** Close a toast. A held action commits now. */
export function dismissToast(id: number): void {
  const e = find(id);
  if (e) commit(e);
}

/** Hold the timer while the pointer or focus is on the toast (WCAG 2.2.1). */
export function pauseToast(id: number): void {
  const e = find(id);
  if (!e || e.view.paused || !e.timer) return;
  clear(e);
  const left = Math.max(0, e.view.remaining - (Date.now() - e.startedAt));
  e.view = { ...e.view, paused: true, remaining: left };
  emit();
}

export function resumeToast(id: number): void {
  const e = find(id);
  if (!e || !e.view.paused) return;
  start(e, Math.max(500, e.view.remaining));
  emit();
}

/** Commit every held action now. Use on sign-out. */
export function flushAll(): void {
  [...entries].forEach(commit);
}

export function getToasts(): readonly Toast[] {
  return snapshot;
}

export function subscribeToasts(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Test helper: drop everything without running any commit. */
export function resetToastsForTests(): void {
  entries.forEach(clear);
  entries = [];
  snapshot = [];
  listeners.clear();
  unsubNet?.();
  unsubNet = null;
}
