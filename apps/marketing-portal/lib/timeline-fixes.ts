// Small pure helpers from the timeline review (F1, F2, F9, F10, F11, F12). No React, so Jest covers them.
import { clipEnd, type BeatClip } from './beat-grid';
import { endLimit, trimEdge } from './timeline-edit';

/** The last beat an edit may reach: the 90 s and song limits, but never below where the Reel already ends (old plans stay editable). */
export const editCap = (clips: BeatClip[], beatsMs: number[], offsetMs: number, analyzedToMs?: number | null) =>
  Math.max(endLimit(beatsMs, offsetMs, analyzedToMs).maxEndBeat, clips.length ? clipEnd(clips[clips.length - 1]) : 0);

/** Sets the length of clip `i` in beats (later clips shift) inside the 90 s and song limit `cap` (see editCap). */
export const setLengthCapped = (clips: BeatClip[], i: number, lenBeats: number, beatCount: number, cap: number): { clips: BeatClip[]; blocked?: string } =>
  i < 0 || i >= clips.length ? { clips, blocked: 'There is no photo there.' } : trimEdge(clips, i, 'end', clips[i].startBeat + Math.round(lenBeats), 'ripple', beatCount, cap);

/** A stable React key per photo block: the photo id, plus a count when the same photo repeats. A move then keeps the node (and its focus). */
export function clipKeys(clips: BeatClip[]): string[] {
  const seen = new Map<string, number>();
  return clips.map((c) => {
    const n = seen.get(c.photoId) ?? 0;
    seen.set(c.photoId, n + 1);
    return n ? `${c.photoId}#${n}` : c.photoId;
  });
}

/** The index a photo selection points at now. `i` was its index and `id` its photo when chosen; after Undo or a move the index may point at another photo. Null when it is gone. */
export function resolveSel(clips: BeatClip[], i: number | null, id: string | null): number | null {
  if (i == null || !id) return null;
  if (clips[i]?.photoId === id) return i;
  const k = clips.findIndex((c) => c.photoId === id);
  return k >= 0 ? k : null;
}

/**
 * Delete or Backspace removes the selected photo only when focus is on the photo block, or on something that is not a control.
 * A focused button, link, field, slider or menu (like "Done") keeps its own meaning for the key.
 */
export function deleteKeyApplies(t: { tag: string; role: string | null; inClipBlock: boolean }): boolean {
  if (t.inClipBlock) return true;
  if (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(t.tag.toUpperCase())) return false;
  return !t.role || !['button', 'slider', 'link', 'menuitem', 'checkbox', 'switch', 'tab', 'textbox'].includes(t.role);
}

/** How far the lifted photo is drawn from where it was lifted: the finger's move plus the lane's scroll since the lift. */
export const ghostDx = (x: number, x0: number, scrollLeft: number, scrollLeft0: number) => x - x0 + (scrollLeft - scrollLeft0);

export const EDGE_DWELL_MS = 300;
/** Edge scroll for a reorder drag: 0 until the finger has rested in the zone for EDGE_DWELL_MS. `zoneSince` is null outside the zone. */
export function dwellScroll(rawDelta: number, zoneSince: number | null, now: number): number {
  return rawDelta === 0 || zoneSince == null || now - zoneSince < EDGE_DWELL_MS ? 0 : rawDelta;
}

/** Width of a cut handle's touch area from its two gaps: to the previous handle and to the next thing (a cut, or the end handle). */
export const gapPx = (prevPx: number, curPx: number, nextPx: number) => Math.min(curPx - prevPx, nextPx - curPx);
