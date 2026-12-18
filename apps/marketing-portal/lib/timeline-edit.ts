// Pure edits for the photo timeline (edge trim, reorder with length, limits, snapping).
// No React and no clock, so Jest can cover it. Builds on lib/beat-grid.ts. Times are Reel ms; beats are grid indexes.

import { clipEnd, clipTimes, dragBeat, moveCut, msToPos, pxToMs, setLength, type BeatClip } from './beat-grid';

/** How an edge drag treats the clips after it: ripple shifts them (total changes), roll gives the change to the neighbour (total stays). */
export type TrimMode = 'ripple' | 'roll';
export const MAX_REEL_MS = 90_000;
/** The shortest a photo may be when it is cut freely (Snap off): 100 ms. */
export const MIN_FREE_MS = 100;

/** A free drag lands on a multiple of this many ms: 10 ms or one pixel of the zoom, whichever is coarser. */
export const freeStepMs = (pxPerSec: number) => Math.max(10, 1000 / Math.max(1, pxPerSec));

/** A drag is free (no beat snapping) when Snap is off, or Alt (Option) is held to skip it. */
export const isFreeDrag = (snapOn: boolean, altKey: boolean) => !snapOn || altKey;

export type FreeGrid = { beatsMs: number[]; offsetMs: number };

/**
 * Where a drag at `xInLane` px puts an edge, as a beat position (a fraction between beats when free).
 * Snapped: the nearest of `allowed` beats inside `range`. Free: the pointer's time at freeStepMs resolution, clamped into `range` (positions, may be fractional).
 * Null when nothing is allowed.
 */
export function dragPos(xInLane: number, pxPerSec: number, offsetMs: number, beatsMs: number[], allowed: number[], range: [number, number], free: boolean): number | null {
  if (!free) return dragBeat(xInLane, pxPerSec, offsetMs, beatsMs, allowed, range);
  const q = freeStepMs(pxPerSec);
  const ms = Math.round(Math.round(pxToMs(xInLane, pxPerSec) / q) * q);
  const lo = Math.min(range[0], range[1]);
  return Math.min(range[1], Math.max(lo, msToPos(ms + offsetMs, beatsMs)));
}

/** The range (beat positions) a free drag may take: each side keeps MIN_FREE_MS of the photo next to it. `hiBeat` is the integer limit. */
export function freeRange(loFileMs: number, hiFileMs: number, beatsMs: number[], hiBeat: number): [number, number] {
  const lo = msToPos(loFileMs + MIN_FREE_MS, beatsMs);
  const hi = Math.min(hiBeat, msToPos(hiFileMs - MIN_FREE_MS, beatsMs));
  return hi < lo ? [lo, lo] : [lo, hi];
}

/** "4.237 s": a free edit shows milliseconds; a snapped one two decimals. */
export const msText = (ms: number, free: boolean) => `${(ms / 1000).toFixed(free ? 3 : 2)} s`;

export type EndLimit = { maxEndBeat: number; reason: 'reel' | 'song' | null };

/**
 * The last beat the end of the Reel may reach: the lowest of the Reel limit (90 s), the end of the analysed song and the last beat of the grid.
 * `reason` names what stopped it, or null when only the grid end does. A tie names the Reel limit.
 */
export function endLimit(beatsMs: number[], offsetMs: number, analyzedToMs?: number | null, maxMs = MAX_REEL_MS): EndLimit {
  const last = Math.max(0, beatsMs.length - 1);
  const lastAtOrBefore = (limitFileMs: number) => {
    let k = 0;
    for (let i = 0; i < beatsMs.length && beatsMs[i] <= limitFileMs; i++) k = i;
    return k;
  };
  const reel = lastAtOrBefore(maxMs + offsetMs);
  const song = analyzedToMs != null && Number.isFinite(analyzedToMs) ? lastAtOrBefore(analyzedToMs) : last;
  const max = Math.min(last, reel, song);
  return { maxEndBeat: max, reason: max < last ? (max === reel ? 'reel' : 'song') : null };
}

/**
 * Drags an edge of clip `i` to beat `to`.
 * 'end': the right edge. Ripple changes this clip's length and shifts later ones. Roll gives the change to the next clip (the last clip has no next, so it ripples).
 * 'start': the left edge, which is the cut in front of the clip (clip 0 has none). Ripple keeps the clip's length and changes the clip before; later clips shift. Roll moves the cut only.
 * `maxEndBeat` (from endLimit) caps where the last clip may end.
 */
export function trimEdge(
  clips: BeatClip[], i: number, edge: 'start' | 'end', to: number, mode: TrimMode, beatCount: number, maxEndBeat = beatCount - 1, free?: FreeGrid,
): { clips: BeatClip[]; blocked?: string } {
  if (i < 0 || i >= clips.length) return { clips, blocked: 'There is no photo there.' };
  const cap = Math.min(maxEndBeat, beatCount - 1);
  // The grid limit inside moveCut and setLength is beatCount - 1; passing `cap + 1` as the count applies the lower limit.
  const count = cap + 1;
  const ripple = mode === 'ripple';
  let r: { clips: BeatClip[]; blocked?: string };
  const f = !!free;
  if (edge === 'start') r = moveCut(clips, i, to, ripple, count, f);
  else if (i === clips.length - 1 || ripple) r = setLength(clips, i, to - clips[i].startBeat, count, f);
  else r = moveCut(clips, i + 1, to, false, count, f);
  if (r.blocked && /end of the track data/.test(r.blocked)) return { clips, blocked: 'The Reel cannot be longer than that.' };
  if (f && !r.blocked && r.clips !== clips && clipTimes(r.clips, free.beatsMs, free.offsetMs).some((t) => t.endMs - t.startMs < MIN_FREE_MS - 1e-6)) {
    return { clips, blocked: `A photo cannot be shorter than ${MIN_FREE_MS} ms.` };
  }
  return r;
}

/** Moves the clip at `from` to position `to` with its own length. Later clips are laid out again, gapless. Total length is unchanged. */
export function moveClip(clips: BeatClip[], from: number, to: number): BeatClip[] {
  if (from === to || from < 0 || to < 0 || from >= clips.length || to >= clips.length) return clips;
  const order = clips.slice();
  const [x] = order.splice(from, 1);
  order.splice(to, 0, x);
  let beat = clips[0].startBeat;
  return order.map((c) => {
    const out = { ...c, startBeat: beat };
    beat += c.lenBeats;
    return out;
  });
}

/** Swaps the pictures of two slots; the slot times stay. (The old behaviour, kept as a button.) */
export function swapPhotos(clips: BeatClip[], a: number, b: number): BeatClip[] {
  if (a === b || a < 0 || b < 0 || a >= clips.length || b >= clips.length) return clips;
  return clips.map((c, i) => (i === a ? { ...c, photoId: clips[b].photoId } : i === b ? { ...c, photoId: clips[a].photoId } : c));
}

/** Where a dragged clip lands: the slot whose middle (Reel ms) the pointer time `ms` has passed. `times` are the clips' current start and end. */
export function dropIndex(times: { startMs: number; endMs: number }[], ms: number): number {
  let idx = 0;
  for (let k = 0; k < times.length; k++) if (ms >= (times[k].startMs + times[k].endMs) / 2) idx = k;
  return idx;
}

/** The candidate nearest `ms` within `toleranceMs`, or null. Ties go to the earlier candidate. Candidates may be in any order. */
export function snapTo(ms: number, candidates: number[], toleranceMs: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = Math.abs(c - ms);
    if (d <= toleranceMs && (d < bestD || (d === bestD && best != null && c < best))) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/** Pixels to scroll a lane per frame while a drag is near its edge: negative at the left, positive at the right, 0 in the middle. Speed grows with depth into the zone. */
export function edgeScrollDelta(pointerX: number, left: number, right: number, zone = 48, maxStep = 18): number {
  if (right - left < zone * 2) return 0;
  if (pointerX < left + zone) return -Math.ceil((Math.min(zone, left + zone - pointerX) / zone) * maxStep);
  if (pointerX > right - zone) return Math.ceil((Math.min(zone, pointerX - (right - zone)) / zone) * maxStep);
  return 0;
}

/** The readout over a dragged edge: "+1 beat · 4.0 s · Total 27.5 s". `deltaBeats` is the change in this clip's length. */
export function trimReadout(deltaBeats: number, lenMs: number, totalMs: number, free = false): string {
  const a = Math.abs(deltaBeats);
  const n = free ? Math.round(a * 100) / 100 : a;
  const d = n === 0 ? 'no change' : `${deltaBeats > 0 ? '+' : '−'}${n} ${n === 1 ? 'beat' : 'beats'}`;
  const dp = free ? 3 : 1;
  return `${d} · ${(lenMs / 1000).toFixed(dp)} s · Total ${(totalMs / 1000).toFixed(dp)} s`;
}

/** Removes clip `i`; later clips move up by its length (the total shrinks). Blocked when it is the only clip. */
export function removeClip(clips: BeatClip[], i: number): { clips: BeatClip[]; blocked?: string } {
  if (i < 0 || i >= clips.length) return { clips, blocked: 'There is no photo there.' };
  if (clips.length <= 1) return { clips, blocked: 'A Reel needs at least one photo.' };
  const gone = clips[i].lenBeats;
  return { clips: clips.filter((_, k) => k !== i).map((c, k) => (k >= i ? { ...c, startBeat: c.startBeat - gone } : { ...c })) };
}

/** The beat index nearest to Reel time `reelMs` (any beat, no snap setting). Null for an empty grid. */
export function nearestBeat(beatsMs: number[], offsetMs: number, reelMs: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (let i = 0; i < beatsMs.length; i++) {
    const d = Math.abs(beatsMs[i] - offsetMs - reelMs);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

/** Length in beats (at least 1) that makes clip `i` about `seconds` long, counted from its start. Null for an empty grid or a bad number. */
export function lenForSeconds(clips: BeatClip[], i: number, seconds: number, beatsMs: number[], offsetMs: number): number | null {
  if (!clips[i] || !Number.isFinite(seconds) || seconds <= 0) return null;
  const startMs = i === 0 ? 0 : Math.max(0, (beatsMs[clips[i].startBeat] ?? 0) - offsetMs);
  const end = nearestBeat(beatsMs, offsetMs, startMs + seconds * 1000);
  return end == null ? null : Math.max(1, end - clips[i].startBeat);
}

export const LIFT_HOLD_MS = 400;
export const MOUSE_LIFT_PX = 6;
export const TOUCH_SLOP_PX = 10;

/**
 * What a press on a photo block turns into. Mouse and pen lift the photo once it moves 6 px.
 * A finger lifts it after a 400 ms hold; moving more than 10 px before that is a scroll, so the gesture is dropped.
 */
export function liftDecision(pointerType: string, distPx: number, heldMs: number): 'wait' | 'lift' | 'cancel' {
  if (pointerType === 'touch') {
    if (distPx > TOUCH_SLOP_PX) return heldMs >= LIFT_HOLD_MS ? 'lift' : 'cancel';
    return heldMs >= LIFT_HOLD_MS ? 'lift' : 'wait';
  }
  return distPx > MOUSE_LIFT_PX ? 'lift' : 'wait';
}

/** True when the clips cover [first start, end) with no gap or overlap and every clip is at least one beat. */
export const isGapless = (clips: BeatClip[]) => clips.every((c, i) => c.lenBeats >= 1 && (i === 0 || c.startBeat === clipEnd(clips[i - 1])));

type SeekBeats = { beatsMs: number[]; offsetMs: number } | null;

/**
 * The Reel time (ms) under a pointer on a lane that scrolls. `viewLeft` is the left edge of the scrolling box on screen,
 * `scrollLeft` how far it is scrolled, `padLeft` the space before time 0 inside it. Clamped to 0..maxMs.
 * Snap on: the nearest beat (`beats.beatsMs` are song-file times; `offsetMs` is where Reel time 0 sits in the file).
 * Free (no `beats`): 10 ms or one pixel, whichever is coarser. Not a number: 0.
 */
export function seekTimeAt(p: { clientX: number; viewLeft: number; scrollLeft: number; padLeft?: number; pxPerSec: number; maxMs: number; beats?: SeekBeats }): number {
  const max = Math.max(0, p.maxMs);
  const raw = pxToMs(p.clientX - p.viewLeft + p.scrollLeft - (p.padLeft ?? 0), p.pxPerSec);
  if (!Number.isFinite(raw)) return 0;
  const clamp = (ms: number) => Math.min(max, Math.max(0, ms));
  if (p.beats && p.beats.beatsMs.length) {
    let best = p.beats.beatsMs[0] - p.beats.offsetMs;
    for (const b of p.beats.beatsMs) {
      const t = b - p.beats.offsetMs;
      if (Math.abs(t - raw) < Math.abs(best - raw)) best = t;
    }
    return clamp(Math.round(best));
  }
  const q = freeStepMs(p.pxPerSec);
  return clamp(Math.round(Math.round(raw / q) * q));
}

/** The next playhead time for an arrow key. Beats given (Snap on): the previous or next beat. Else 100 ms (Shift 1 s, Alt one frame). Clamped to 0..maxMs. */
export function nudgePlayhead(ms: number, dir: -1 | 1, o: { maxMs: number; shift?: boolean; alt?: boolean; beats?: SeekBeats }): number {
  const clamp = (v: number) => Math.min(Math.max(0, o.maxMs), Math.max(0, Math.round(v)));
  if (o.beats && !o.alt && o.beats.beatsMs.length) {
    const off = o.beats.offsetMs;
    const ts = o.beats.beatsMs.map((b) => b - off).filter((t) => t >= 0);
    const next = dir > 0 ? ts.find((t) => t > ms + 1) : [...ts].reverse().find((t) => t < ms - 1);
    return clamp(next ?? (dir > 0 ? o.maxMs : 0));
  }
  return clamp(ms + dir * (o.alt ? 1000 / 30 : o.shift ? 1000 : 100));
}
