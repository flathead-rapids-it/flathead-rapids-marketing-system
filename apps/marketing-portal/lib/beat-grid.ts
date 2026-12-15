// Pure maths for the beat timeline: time to pixels, labels, snapping, clip editing and undo.
// No React and no clock, so Jest can cover it. Grid times are milliseconds in preview-file time.

import type { BeatGridData } from './api';

export type Grid = Pick<BeatGridData, 'beats_ms' | 'strength' | 'downbeats' | 'sections' | 'drops' | 'bpm' | 'confidence' | 'first_stable_beat_idx'> &
  Partial<Pick<BeatGridData, 'energy_per_beat' | 'wave' | 'beats_per_bar' | 'analyzed_to_ms' | 'bpm_alternates'>>;

// ---- time and pixels ----
export const msToPx = (ms: number, pxPerSec: number) => (ms / 1000) * pxPerSec;
export const pxToMs = (px: number, pxPerSec: number) => Math.round((px / pxPerSec) * 1000);
export const MIN_ZOOM = 20;
/** 3000 px per second shows one frame (33 ms) as 100 px. */
export const MAX_ZOOM = 3000;
export const FRAME_MS = 1000 / 30;

/** Zoom to `next` px/s keeping the time under viewport x `anchorX` where it was. Returns the clamped zoom and the new scrollLeft. */
export function zoomAround(pxPerSec: number, next: number, scrollLeft: number, anchorX: number): { pxPerSec: number; scrollLeft: number } {
  const z = clampZoom(next);
  const sec = (scrollLeft + anchorX) / pxPerSec;
  return { pxPerSec: z, scrollLeft: Math.max(0, sec * z - anchorX) };
}

/** Slider position 0..100 and zoom px/s, on a log scale so each step feels equal. */
export const zoomToSlider = (z: number) => (Math.log(clampZoom(z) / MIN_ZOOM) / Math.log(MAX_ZOOM / MIN_ZOOM)) * 100;
export const sliderToZoom = (v: number) => clampZoom(MIN_ZOOM * Math.pow(MAX_ZOOM / MIN_ZOOM, Math.min(100, Math.max(0, v)) / 100));

/** Distance between two touches, to the zoom factor of a pinch. */
export const pinchFactor = (startDist: number, dist: number) => (startDist > 0 && dist > 0 ? dist / startDist : 1);

const TICK_STEPS_MS = [FRAME_MS, 100, 200, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000];
/** The smallest tick step (ms) that leaves at least `minPx` between labels. Goes down to one frame. */
export function tickStepMs(pxPerSec: number, minPx = 64): number {
  return TICK_STEPS_MS.find((s) => (s / 1000) * pxPerSec >= minPx) ?? 60_000;
}

/** Tick times (Reel ms) in [fromMs, toMs]. Capped, so a bad range cannot make thousands of nodes. */
export function ticksIn(fromMs: number, toMs: number, stepMs: number, cap = 400): number[] {
  const out: number[] = [];
  for (let k = Math.max(0, Math.ceil(fromMs / stepMs)); k * stepMs <= toMs && out.length < cap; k++) out.push(k * stepMs);
  return out;
}

/** Label for a tick: m:ss for whole seconds, then tenths, then hundredths of a second. */
export function tickLabel(ms: number, stepMs: number): string {
  if (stepMs >= 1000) return `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`;
  return `${(ms / 1000).toFixed(stepMs >= 100 ? 1 : 2)}s`;
}

/** The beat a pointer is over while dragging a cut: x relative to the lane, pick among `allowed` within the cut's range. */
export function dragBeat(xInLane: number, pxPerSec: number, offsetMs: number, beatsMs: number[], allowed: number[], range: [number, number]): number | null {
  return nearestCut(pxToMs(xInLane, pxPerSec) + offsetMs, beatsMs, allowed.filter((b) => b >= range[0] && b <= range[1]));
}
export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : 80));

/** Pixels per second that fit `spanMs` into `widthPx` (clamped to the zoom range). Used by "Whole song". */
export const fitZoom = (spanMs: number, widthPx: number) => clampZoom((widthPx / Math.max(1, spanMs)) * 1000);

/** Reel-time ms of each real drop (not breaks or builds), earliest first. Drops before Reel time 0 are left out. */
export function dropTimes(g: Pick<Grid, 'drops'>, offsetMs: number): number[] {
  return g.drops.filter((d) => d.kind === 'drop' && d.t_ms - offsetMs > 0).map((d) => d.t_ms - offsetMs).sort((x, y) => x - y);
}

/** Seconds of picture kept after the drop, so the cut on the drop has a photo to show. */
export const DROP_TAIL_MS = 2000;

/** Reel length in whole seconds that reaches the drop at `dropMs` (Reel time) and keeps a short tail. At least 3 s, at most 90 s. */
export const lengthToReachDrop = (dropMs: number) => Math.min(90, Math.max(3, Math.ceil((dropMs + DROP_TAIL_MS) / 1000)));

/** True when one cut (the start of any clip after the first) lies within `tolMs` of `dropMs`. Times are Reel time. */
export const cutOnDrop = (times: { startMs: number }[], dropMs: number, tolMs = 100) => times.some((t, i) => i > 0 && Math.abs(t.startMs - dropMs) <= tolMs);

/** 83400 -> "1:23". */
export const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// ---- bars and beats ----
/** Bar and beat number (both start at 1) of a beat index. Before the first downbeat the bar is 0. */
export function barBeat(pos: number, downbeats: number[]): { bar: number; beat: number } {
  const idx = Math.floor(pos + 1e-6); // a free cut lies between beats: it is named by the beat before it
  let bar = 0;
  let start = 0;
  for (let i = 0; i < downbeats.length && downbeats[i] <= idx; i++) {
    bar = i + 1;
    start = downbeats[i];
  }
  return { bar, beat: idx - start + 1 };
}

/** The text a screen reader says for a cut handle. `startMs` is in Reel time. */
export function cutValueText(startMs: number, idx: number, lenBeats: number, downbeats: number[]): string {
  const { bar, beat } = barBeat(idx, downbeats);
  return `${(startMs / 1000).toFixed(1)} seconds, bar ${bar}, beat ${beat}, ${lenBeats} ${lenBeats === 1 ? 'beat' : 'beats'} long`;
}

export type BeatKind = 'downbeat' | 'strong' | 'weak';

/** Downbeat, strong (strength in the top 25%) or weak. */
export function beatKinds(g: Pick<Grid, 'strength' | 'downbeats' | 'beats_ms'>): BeatKind[] {
  const sorted = [...g.strength].sort((a, b) => a - b);
  const cut = sorted.length ? sorted[Math.floor(sorted.length * 0.75)] : Infinity;
  const down = new Set(g.downbeats);
  return g.beats_ms.map((_, i) => (down.has(i) ? 'downbeat' : (g.strength[i] ?? 0) >= cut && cut > 0 ? 'strong' : 'weak'));
}

/** Beats whose cut score is in the top 20%: downbeat, strong, near a section start or a drop. */
export function goodCutBeats(g: Pick<Grid, 'strength' | 'downbeats' | 'beats_ms' | 'sections' | 'drops'>): Set<number> {
  const down = new Set(g.downbeats);
  const gap = g.beats_ms.length > 1 ? (g.beats_ms[g.beats_ms.length - 1] - g.beats_ms[0]) / (g.beats_ms.length - 1) : 500;
  const scores = g.beats_ms.map((t, i) => {
    let s = (down.has(i) ? 30 : 0) + (g.strength[i] ?? 0) / 4;
    if (g.sections.some((x) => Math.abs(x.start_ms - t) <= gap)) s += 25;
    if (g.drops.some((d) => d.kind === 'drop' && d.beat_idx === i)) s += 60;
    return s;
  });
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const keep = Math.max(1, Math.floor(order.length * 0.2));
  return new Set(order.slice(0, keep).filter(([s]) => s > 0).map(([, i]) => i));
}

/** One sentence next to the waveform, also the aria-describedby text. */
export function gridSummary(g: Pick<Grid, 'bpm' | 'confidence' | 'sections' | 'drops'>): string {
  const drops = g.drops.filter((d) => d.kind === 'drop');
  const n = (k: number, one: string, many: string) => (k === 1 ? `one ${one}` : `${k} ${many}`);
  const parts = [`${Math.round(g.bpm)} BPM`, `beat match ${g.confidence.label}`, n(g.sections.length, 'section', 'sections')];
  if (drops.length) parts.push(`${n(drops.length, 'drop', 'drops')} at ${drops.map((d) => clock(d.t_ms)).join(', ')}`);
  return parts.join(', ');
}

export const CONFIDENCE_TEXT: Record<'good' | 'ok' | 'low', { label: string; icon: string }> = {
  good: { label: 'Beat match: Good', icon: '✓' },
  ok: { label: 'Beat match: OK', icon: '○' },
  low: { label: 'Beat match: Low', icon: '⚠' },
};

/** The wave bytes (0 to 255) from base64. Empty when absent or broken. */
export function decodeWave(b64: string | undefined): Uint8Array {
  if (!b64) return new Uint8Array(0);
  try {
    const bin = atob(b64);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array(0);
  }
}

// ---- snapping ----
export type SnapUnit = '1' | '2' | '4' | 'bar' | 'custom';
export type Snap = { unit: SnapUnit; custom: number };
export const SNAP_LABEL: Record<SnapUnit, string> = { '1': '1 beat', '2': '2 beats', '4': '4 beats', bar: '1 bar', custom: 'Custom' };
export const clampCustom = (n: number) => Math.min(16, Math.max(1, Math.round(Number.isFinite(n) ? n : 1)));

/** Beats per step for a snap setting. 'bar' is the median bar length in beats (4 when unknown). */
export function snapBeats(s: Snap, downbeats: number[]): number {
  if (s.unit === 'custom') return clampCustom(s.custom);
  if (s.unit === 'bar') {
    const gaps = downbeats.slice(1).map((d, i) => d - downbeats[i]).sort((a, b) => a - b);
    return gaps.length ? gaps[Math.floor(gaps.length / 2)] : 4;
  }
  return Number(s.unit);
}

/**
 * Beat indexes a cut may sit on: every `step` beats counted from the first downbeat.
 * Step 1 allows every beat. Index 0 is never a cut (the Reel starts there).
 */
export function allowedCuts(beatCount: number, downbeats: number[], step: number): number[] {
  const origin = downbeats.length ? downbeats[0] : 0;
  const out: number[] = [];
  for (let i = 1; i < beatCount; i++) if (step <= 1 || (((i - origin) % step) + step) % step === 0) out.push(i);
  return out;
}

/** The allowed beat nearest a time (Reel time + offset = file time). Ties go to the earlier beat. */
export function nearestCut(fileMs: number, beatsMs: number[], allowed: number[]): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const i of allowed) {
    const d = Math.abs(beatsMs[i] - fileMs);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

// ---- clips on the beat grid ----
/**
 * Beat positions are numbers: a whole number is a beat of the grid, a fraction lies between two beats (a free cut made with Snap off).
 * File time of position `pos`, interpolated between the two beats around it. Clamped to the grid.
 */
export function posToMs(pos: number, beatsMs: number[]): number {
  if (!beatsMs.length) return 0;
  const p = Math.min(beatsMs.length - 1, Math.max(0, pos));
  const k = Math.floor(p);
  const f = p - k;
  return f === 0 || k + 1 >= beatsMs.length ? beatsMs[k] : beatsMs[k] + f * (beatsMs[k + 1] - beatsMs[k]);
}

/** A length in beats for a label: whole numbers as they are, a free length with two decimals. */
export const fmtBeats = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** The position (see posToMs) of file time `fileMs`, to 4 decimals. Before the first or after the last beat it is clamped. */
export function msToPos(fileMs: number, beatsMs: number[]): number {
  const n = beatsMs.length;
  if (n < 2 || fileMs <= beatsMs[0]) return 0;
  if (fileMs >= beatsMs[n - 1]) return n - 1;
  let k = 0;
  while (k + 1 < n - 1 && beatsMs[k + 1] <= fileMs) k++;
  const span = beatsMs[k + 1] - beatsMs[k];
  return Math.round((k + (span > 0 ? (fileMs - beatsMs[k]) / span : 0)) * 1e4) / 1e4;
}

/** One photo with its first beat and its length in beats. The first clip always starts at Reel time 0. */
export type BeatClip = { photoId: string; startBeat: number; lenBeats: number };

export const clipEnd = (c: BeatClip) => c.startBeat + c.lenBeats;

/** Start and end (Reel time) of each clip. A clip ends where the next starts; the first starts at 0. */
export function clipTimes(clips: BeatClip[], beatsMs: number[], offsetMs: number): { startMs: number; endMs: number }[] {
  const at = (i: number) => Math.max(0, posToMs(i, beatsMs) - offsetMs);
  return clips.map((c, i) => ({ startMs: i === 0 ? 0 : at(c.startBeat), endMs: at(clipEnd(c)) }));
}

/** Where the last beat limit lies: clips may not run past the last beat of the grid. */
const lastBeat = (beatCount: number) => beatCount - 1;

/**
 * Moves the cut in front of clip `i` (i >= 1) to beat `to`.
 * Trim moves only the two clips next to it. Ripple keeps every later clip's length and shifts them.
 * Returns the same array and a reason when the move is not allowed.
 */
export function moveCut(clips: BeatClip[], i: number, to: number, ripple: boolean, beatCount: number, free = false): { clips: BeatClip[]; blocked?: string } {
  if (i < 1 || i >= clips.length) return { clips, blocked: 'There is no cut there.' };
  const d = to - clips[i].startBeat;
  if (d === 0) return { clips };
  const prev = clips[i - 1];
  const min = free ? 1e-6 : 1; // a free cut is checked in ms by the caller
  if (prev.lenBeats + d < min) return { clips, blocked: free ? 'The photo before would be too short.' : 'The photo before would be shorter than 1 beat.' };
  if (!ripple && clips[i].lenBeats - d < min) return { clips, blocked: free ? 'The photo after would be too short.' : 'The photo after would be shorter than 1 beat.' };
  const next = clips.map((c) => ({ ...c }));
  next[i - 1].lenBeats += d;
  next[i].startBeat += d;
  if (ripple) for (let k = i + 1; k < next.length; k++) next[k].startBeat += d;
  else next[i].lenBeats -= d;
  if (clipEnd(next[next.length - 1]) > lastBeat(beatCount)) return { clips, blocked: 'That runs past the end of the track data.' };
  return { clips: next };
}

/** The lowest and highest beat the cut in front of clip `i` may take. */
export function cutRange(clips: BeatClip[], i: number, ripple: boolean, beatCount: number): [number, number] {
  const min = clips[i - 1].startBeat + 1;
  const max = ripple ? clips[i].startBeat + (lastBeat(beatCount) - clipEnd(clips[clips.length - 1])) : clipEnd(clips[i]) - 1;
  return max < min ? [clips[i].startBeat, clips[i].startBeat] : [min, max];
}

/** Sets the length of clip `i` in beats; later clips shift (ripple). */
export function setLength(clips: BeatClip[], i: number, lenBeats: number, beatCount: number, free = false): { clips: BeatClip[]; blocked?: string } {
  const len = free ? lenBeats : Math.round(lenBeats);
  if (i < 0 || i >= clips.length) return { clips, blocked: 'There is no photo there.' };
  if (len < (free ? 1e-6 : 1)) return { clips, blocked: free ? 'The photo would be too short.' : 'A photo needs at least 1 beat.' };
  const d = len - clips[i].lenBeats;
  if (d === 0) return { clips };
  const next = clips.map((c) => ({ ...c }));
  next[i].lenBeats = len;
  for (let k = i + 1; k < next.length; k++) next[k].startBeat += d;
  if (clipEnd(next[next.length - 1]) > lastBeat(beatCount)) return { clips, blocked: 'That runs past the end of the track data.' };
  return { clips: next };
}

/** Moves the photo at `from` to `to`. Lengths and cut beats stay; only the pictures change places. */
export function reorderPhotos(clips: BeatClip[], from: number, to: number): BeatClip[] {
  if (from === to || from < 0 || to < 0 || from >= clips.length || to >= clips.length) return clips;
  const ids = clips.map((c) => c.photoId);
  const [x] = ids.splice(from, 1);
  ids.splice(to, 0, x);
  return clips.map((c, i) => ({ ...c, photoId: ids[i] }));
}

/** Reel length in ms: the end of the last clip. */
export function totalMs(clips: BeatClip[], beatsMs: number[], offsetMs: number): number {
  const t = clipTimes(clips, beatsMs, offsetMs);
  return t.length ? t[t.length - 1].endMs : 0;
}

// ---- undo ----
export const HISTORY_LIMIT = 50;
export type History<T> = { past: T[]; present: T; future: T[] };
export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });
export function commit<T>(h: History<T>, next: T): History<T> {
  if (Object.is(next, h.present)) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] };
}
export const undo = <T>(h: History<T>): History<T> =>
  h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h;
export const redo = <T>(h: History<T>): History<T> =>
  h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h;

// ---- keyboard ----
/** What a key does on a focused cut handle, in beats (or a jump). Null for other keys. */
export function handleKey(key: string, shift: boolean, step: number, barBeats: number): { move: number } | { jump: 'start' | 'end' } | { cancel: true } | null {
  if (key === 'ArrowRight' || key === 'ArrowUp') return { move: shift ? barBeats : step };
  if (key === 'ArrowLeft' || key === 'ArrowDown') return { move: -(shift ? barBeats : step) };
  if (key === 'Home') return { jump: 'start' };
  if (key === 'End') return { jump: 'end' };
  if (key === 'Escape') return { cancel: true };
  return null;
}

/** The sentence the live region says after a cut moved. */
export function cutAnnouncement(cutNo: number, bar: number, beat: number, photoNo: number, lenBeats: number, lenMs: number, totalMsValue: number): string {
  return `Cut ${cutNo} moved to bar ${bar} beat ${beat}. Photo ${photoNo} is now ${lenBeats} ${lenBeats === 1 ? 'beat' : 'beats'}, ${(lenMs / 1000).toFixed(1)} seconds. Total ${(totalMsValue / 1000).toFixed(1)} seconds.`;
}

// ---- phone timeline: centre playhead, select and nudge ----
/** Seconds of the song a phone sees at first. Wider screens keep the old 80 px/s. */
export const DEFAULT_VIEW_SECONDS = 8;
/** Starting zoom for a view `viewPx` wide: about 8 s on a phone, never above 80 px/s. */
export const defaultZoom = (viewPx: number) => clampZoom(Math.min(80, viewPx / DEFAULT_VIEW_SECONDS));

/** Time (Reel ms) under the fixed centre line. The lanes have half a view of padding on each side, so scrollLeft 0 is time 0. */
export const centreMs = (scrollLeft: number, pxPerSec: number, spanMs: number) => Math.min(spanMs, Math.max(0, pxToMs(scrollLeft, pxPerSec)));
/** The scrollLeft that puts Reel time `ms` under the centre line. */
export const scrollForMs = (ms: number, pxPerSec: number) => Math.max(0, msToPx(ms, pxPerSec));

/**
 * Where the nudge buttons send a cut: `move` beats from `current` (negative = earlier), kept inside `inRange`
 * (the beats the cut may take). Always moves at least one allowed place in that direction when there is one. Null when it cannot move.
 */
export function nudgeTarget(current: number, move: number, inRange: number[]): number | null {
  if (!inRange.length || move === 0) return null;
  const want = current + move;
  let best = inRange[0];
  for (const b of inRange) if (Math.abs(b - want) < Math.abs(best - want)) best = b;
  if (move > 0 ? best > current : best < current) return best;
  const step = move > 0 ? inRange.find((b) => b > current) : [...inRange].reverse().find((b) => b < current);
  return step ?? null;
}

/**
 * The nudge buttons: moves the cut in front of clip `i` by `move` beats (every beat allowed), inside its range.
 * Returns the new clips and the live-region sentence, or a reason it cannot move.
 */
export function nudgeCut(clips: BeatClip[], i: number, move: number, ripple: boolean, beatsMs: number[], downbeats: number[], offsetMs: number, count = beatsMs.length): { clips: BeatClip[]; text?: string; blocked?: string } {
  // `count` is the beat count the Reel may run to: beatsMs.length, or the 90 s and song limit + 1 (see editCap).
  if (i < 1 || i >= clips.length) return { clips, blocked: 'There is no cut there.' };
  const [lo, hi] = cutRange(clips, i, ripple, count);
  const inRange = allowedCuts(Math.min(count, beatsMs.length), downbeats, 1).filter((b) => b >= lo && b <= hi);
  const to = nudgeTarget(clips[i].startBeat, move, inRange);
  if (to == null) return { clips, blocked: 'That cut cannot move any further.' };
  const r = moveCut(clips, i, to, ripple, count);
  if (r.blocked) return r;
  const { bar, beat } = barBeat(to, downbeats);
  const t = clipTimes(r.clips, beatsMs, offsetMs);
  return { clips: r.clips, text: cutAnnouncement(i, bar, beat, i + 1, r.clips[i].lenBeats, t[i].endMs - t[i].startMs, t[t.length - 1].endMs) };
}

/** Width of a cut handle's touch area: 44 px, narrower when the next handle is closer than that, never under `min`. */
export const handleHitWidth = (gapPx: number, full = 44, min = 16) => Math.max(min, Math.min(full, Math.floor(gapPx)));

/** "0:04.00": the readout over the centre line and the selected cut. */
export function preciseClock(ms: number): string {
  const m = Math.max(0, Math.round(ms));
  return `${Math.floor(m / 60_000)}:${String(Math.floor((m % 60_000) / 1000)).padStart(2, '0')}.${String(Math.floor((m % 1000) / 10)).padStart(2, '0')}`;
}
