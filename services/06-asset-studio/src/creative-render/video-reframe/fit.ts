// Pure decisions for a reframed ad video (V3b, Tier A). No ffmpeg, no files, no database.
//   fitPlan      how the source becomes the slot's shape: scale, crop around the focal box, or blur-fill.
//   trimPlan     how long the file is, cut on the last whole beat when the Reel has a beat plan.
//   overlayTimes the time rules for overlays when the file is shorter than the master.
import { computeCrop, type Box as PxBox } from '../../crop.js';
import { FPS } from '../../reel-args.js';

/** A box as fractions (0..1) of the frame, the shape of creative_masters.focal.box. */
export interface FracBox { x: number; y: number; w: number; h: number }

export type FitPlan =
  | { mode: 'scale'; reframed: false }
  | { mode: 'crop'; crop: PxBox; reframed: false }
  | { mode: 'blurfill'; reframed: true; why: 'focal_outside_crop' | 'crop_loses_too_much' };

/** Aspect ratios this close are the same shape (Meta's own tolerance is 1%). */
export const SAME_RATIO_TOL = 0.01;
/**
 * shortcut: when the slot is WIDER than the source, a crop keeps only a slice of the picture. Under this share of the source area we
 * blur-fill instead (a 9:16 phone video cropped to 16:9 keeps 32%: heads and no bodies, upscaled 1.8x). 4:5 keeps 70%, 1:1 keeps 56%.
 * A guess, not measured on real footage; change it when the owner has seen real files.
 */
export const MIN_KEEP_WHEN_WIDER = 0.45;

const inside = (inner: PxBox, outer: PxBox) =>
  inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1;

/** `src` is the upright size of the source in pixels. `focal` is the master's focal box in fractions, or null. */
export function fitPlan(src: { w: number; h: number }, slot: { ratio: { w: number; h: number } }, focal: FracBox | null): FitPlan {
  const tr = slot.ratio.w / slot.ratio.h;
  const sr = src.w / src.h;
  if (Math.abs(sr / tr - 1) <= SAME_RATIO_TOL) return { mode: 'scale', reframed: false };
  const focus: PxBox | null = focal ? { x: focal.x * src.w, y: focal.y * src.h, w: focal.w * src.w, h: focal.h * src.h } : null;
  const win = computeCrop(src.w, src.h, slot.ratio.w, slot.ratio.h, focus);
  if (focus && !inside(focus, win)) return { mode: 'blurfill', reframed: true, why: 'focal_outside_crop' };
  if (tr > sr && (win.w * win.h) / (src.w * src.h) < MIN_KEEP_WHEN_WIDER) return { mode: 'blurfill', reframed: true, why: 'crop_loses_too_much' };
  return { mode: 'crop', crop: win, reframed: false };
}

export interface DurationLimits {
  /** Longest allowed by any duration rule of the slot (error or warn): cutting shorter than a "recommended" limit is harmless. */
  maxMs: number | null;
  /** Shortest allowed by an error rule. A source shorter than this is blocked, never looped. */
  minMs: number;
}

/** Reads the slot's duration rules (value {minMs?, maxMs?}). */
export function durationLimits(rules: ReadonlyArray<{ check: string; severity: string; value: unknown }>): DurationLimits {
  let maxMs: number | null = null;
  let minMs = 0;
  for (const r of rules) {
    if (r.check !== 'duration') continue;
    const v = r.value as { minMs?: number; maxMs?: number };
    if (typeof v.maxMs === 'number') maxMs = maxMs === null ? v.maxMs : Math.min(maxMs, v.maxMs);
    if (r.severity === 'error' && typeof v.minMs === 'number') minMs = Math.max(minMs, v.minMs);
  }
  return { maxMs, minMs };
}

export type TrimPlan = { ok: true; frames: number; trimmed: boolean } | { ok: false; reason: 'too_short' };

const toFrames = (ms: number, fps: number) => Math.floor((ms * fps) / 1000 + 1e-6);

/**
 * `srcMs` is what the source offers; `fps` is the output frame rate (29.97 for Amazon, so a 120 s cap is not passed by 0.1%). `beatMs` is one beat of the track when the Reel spec has a beat plan (read only).
 * Longer than the slot allows: cut to the longest whole number of beats that fits (else the longest whole frame count).
 * Shorter than the slot's minimum: too_short.
 */
export function trimPlan(srcMs: number, limits: DurationLimits, beatMs?: number | null, fps = FPS): TrimPlan {
  if (srcMs < limits.minMs) return { ok: false, reason: 'too_short' };
  const have = toFrames(srcMs, fps);
  if (limits.maxMs === null || srcMs <= limits.maxMs) return { ok: true, frames: have, trimmed: false };
  const max = toFrames(limits.maxMs, fps);
  const beat = beatMs && beatMs > 0 ? Math.round((beatMs * fps) / 1000) : 0;
  let frames = beat > 0 ? Math.floor(max / beat) * beat : max;
  if (frames <= 0) frames = max; // a beat longer than the limit: cut on the frame
  if ((frames * 1000) / fps < limits.minMs) return { ok: false, reason: 'too_short' };
  return { ok: true, frames, trimmed: true };
}

/** How long a photo master plays as a video: 6 s, or the slot's minimum when that is longer, never over the slot's maximum. */
export const STILL_MS = 6_000;
export function stillMs(limits: DurationLimits): number {
  const want = Math.max(STILL_MS, limits.minMs);
  return limits.maxMs === null ? want : Math.min(want, limits.maxMs);
}

export interface TimedOverlay { id?: string; start_ms: number; end_ms: number; fade_ms?: number }
/** An overlay that would be on screen less than this after the cut is dropped, unless it was shorter than this to begin with. */
export const MIN_VISIBLE_MS = 1_000;

/**
 * Time rules for overlays when the variant is cut to `keepMs` (the cut always keeps the start, so nothing shifts):
 *  starts at or after the cut        dropped ('after_cut')
 *  ends after the cut                ends at the cut; its fade is shortened to fit
 *  visible under 1 s after the cut   dropped ('too_brief'), unless it was shorter than 1 s already
 */
export function overlayTimes<T extends TimedOverlay>(overlays: readonly T[], keepMs: number): { kept: T[]; dropped: { id?: string; reason: 'after_cut' | 'too_brief' }[] } {
  const kept: T[] = [];
  const dropped: { id?: string; reason: 'after_cut' | 'too_brief' }[] = [];
  for (const o of overlays) {
    if (o.start_ms >= keepMs) { dropped.push({ id: o.id, reason: 'after_cut' }); continue; }
    const end = Math.min(o.end_ms, keepMs);
    const was = o.end_ms - o.start_ms;
    if (end - o.start_ms < Math.min(was, MIN_VISIBLE_MS)) { dropped.push({ id: o.id, reason: 'too_brief' }); continue; }
    const fade = o.fade_ms === undefined ? undefined : Math.min(o.fade_ms, Math.floor((end - o.start_ms) / 2));
    kept.push({ ...o, end_ms: end, ...(fade === undefined ? {} : { fade_ms: fade }) });
  }
  return { kept, dropped };
}
