// Held delete for the Library (UX PR-3, "Shared Undo rule"). The item leaves the screen at once, a toast
// says "Not saved yet. Undo" for 8 s, and the API is called only when the hold ends.
// Undo cancels the call. If the tab closes inside the hold the call never happens and the item is still there next time.
// If the call fails, the item comes back and a toast says why (for example "in a campaign").
import { ApiError } from './api';
import { pushToast } from './toast';

/** The list without the held ids. Held items keep their place in `list`, so Undo needs no re-insert: drop the id from `held`. */
export function withoutHeld<T extends { id: string }>(list: readonly T[], held: ReadonlySet<string>): T[] {
  return held.size === 0 ? [...list] : list.filter((x) => !held.has(x.id));
}

export const withHeld = (held: ReadonlySet<string>, id: string): Set<string> => new Set(held).add(id);

export function withoutId(held: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(held);
  next.delete(id);
  return next;
}

export type HeldDelete = {
  /** What the toast says before "Not saved yet. Undo", for example `Photo "a.jpg" hidden.` */
  text: string;
  /** Name for the failure toast. */
  name: string;
  /** The real API call. Runs once, after the hold. Never after Undo. */
  commit: () => Promise<unknown>;
  /** The call worked: drop the item for good (and reload what needs it). */
  onCommitted: () => void;
  /** Undo, or the call failed: put the item back on screen. */
  onRestore: () => void;
};

/** Starts the hold. Returns the toast id. */
export function holdDelete(h: HeldDelete): number {
  return pushToast({
    text: `${h.text} Not saved yet.`,
    undo: { onUndo: h.onRestore },
    onExpire: async () => {
      try {
        await h.commit();
      } catch (e) {
        h.onRestore();
        pushToast({ text: `${h.name}: ${e instanceof ApiError ? e.message : 'could not delete it. It is back in the list.'}`, ms: 8000 });
        return;
      }
      h.onCommitted();
    },
  });
}
