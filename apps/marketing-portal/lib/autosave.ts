// Autosave for one draft post: the debounce, the outcome words, and the local backup of unsaved text.
// Pure and browser-free so it tests in node. The screen (components/objective/ItemView.tsx) supplies `run`.
//
// Rules: autosave only runs for drafts (the screen only touches it then). It sends caption, channels and link
// only: never a submit, an approval, a schedule or a mode. A stale answer (409 STALE) stops autosave until the
// person picks a side; the local text is never replaced.
import { isOnline } from './network';

export const AUTOSAVE_MS = 1500;
export const BACKUP_PREFIX = 'post-draft:';

export type Fields = { caption: string; channels: string[]; link: string };

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date }
  | { kind: 'offline' }
  | { kind: 'stale' }
  | { kind: 'error'; message: string };

export const isDirty = (a: Fields, b: Fields): boolean => a.caption !== b.caption || a.link !== b.link || a.channels.join() !== b.channels.join();

/** The PATCH body for the form fields. */
export const patchOf = (f: Fields) => ({ caption: f.caption, channels: f.channels, link_url: f.link.trim() || null });

export const isStale = (e: unknown): boolean => (e as { status?: number; code?: string } | null)?.status === 409 && (e as { code?: string }).code === 'STALE';

const clock = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Denver' });

/** The words in the save chip. Empty when there is nothing to say. */
export function chipText(s: SaveState): string {
  switch (s.kind) {
    case 'saving': return 'Saving…';
    case 'saved': return `Saved ${clock(s.at)}`;
    case 'offline': return 'Not saved: offline';
    case 'stale': return 'Not saved: someone else changed this';
    case 'error': return `Not saved: ${s.message}`;
    default: return '';
  }
}

export type Autosaver = { touch: () => void; flush: () => Promise<void>; unblock: () => void; cancel: () => void };

/**
 * `run` does the PATCH (and returns without doing anything when nothing changed); it throws on failure.
 * touch() waits `delay` ms of quiet, then saves. flush() saves now (blur, leaving, the Save button, back online).
 * One save at a time: a change during a save triggers one more save after it.
 */
export function createAutosaver(o: { run: () => Promise<void>; onState: (s: SaveState) => void; delay?: number; online?: () => boolean; now?: () => Date }): Autosaver {
  const online = o.online ?? isOnline;
  const now = o.now ?? (() => new Date());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight = false;
  let again = false;
  let blocked = false;

  const clear = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };

  async function flush(): Promise<void> {
    clear();
    if (blocked) return;
    if (inflight) { again = true; return; }
    if (!online()) return o.onState({ kind: 'offline' });
    inflight = true;
    o.onState({ kind: 'saving' });
    let ok = false;
    try {
      await o.run();
      ok = true;
      o.onState({ kind: 'saved', at: now() });
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (isStale(e)) { blocked = true; o.onState({ kind: 'stale' }); }
      else if (code === 'NETWORK') o.onState({ kind: 'offline' });
      else o.onState({ kind: 'error', message: (e as { message?: string } | null)?.message || 'could not save' });
    }
    inflight = false;
    const more = again;
    again = false;
    if (ok && more) await flush();
  }

  return {
    touch: () => { if (blocked) return; clear(); timer = setTimeout(() => void flush(), o.delay ?? AUTOSAVE_MS); },
    flush,
    unblock: () => { blocked = false; },
    cancel: () => { clear(); again = false; },
  };
}

// ---- local backup of unsaved text ------------------------------------------------------------

export type Backup = Fields & { at: string };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function writeBackup(st: Store, id: string, f: Fields, now = new Date()): void {
  try { st.setItem(BACKUP_PREFIX + id, JSON.stringify({ ...f, at: now.toISOString() })); } catch { /* storage full or blocked: the backup is a bonus */ }
}
export function clearBackup(st: Store, id: string): void {
  try { st.removeItem(BACKUP_PREFIX + id); } catch { /* same */ }
}
export function readBackup(st: Store, id: string): Backup | null {
  try {
    const b = JSON.parse(st.getItem(BACKUP_PREFIX + id) ?? 'null');
    if (b && typeof b.caption === 'string' && typeof b.link === 'string' && Array.isArray(b.channels) && typeof b.at === 'string') return b as Backup;
  } catch { /* unreadable: ignore */ }
  return null;
}

/** The backup to offer: it differs from the server copy and is newer than it. */
export function restorable(b: Backup | null, server: Fields, serverUpdatedAt?: string): Backup | null {
  if (!b || !isDirty(b, server)) return null;
  const s = serverUpdatedAt ? Date.parse(serverUpdatedAt) : NaN;
  return Number.isNaN(s) || Date.parse(b.at) > s ? b : null;
}
