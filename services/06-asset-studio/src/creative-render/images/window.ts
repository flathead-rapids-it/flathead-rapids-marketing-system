// Where the crop window goes and how big the output is. Pure numbers, no sharp, no I/O.
// The crop maths itself is computeCrop in ../../crop.ts (imported, not copied or edited).
import { computeCrop, type Box } from '../../crop.js';

/** The master's focal box: fractions (0..1) of the upright photo. Anything else is "no focal box" (null). */
export function focusPixels(focal: any, imgW: number, imgH: number): { box: Box; source: string } | null {
  const b = focal?.box;
  const ok = b && ['x', 'y', 'w', 'h'].every((k) => typeof b[k] === 'number' && Number.isFinite(b[k])) && b.w > 0 && b.h > 0 && b.x >= 0 && b.y >= 0 && b.x + b.w <= 1.0001 && b.y + b.h <= 1.0001;
  if (!ok) return null;
  return { box: { x: b.x * imgW, y: b.y * imgH, w: b.w * imgW, h: b.h * imgH }, source: typeof focal.source === 'string' ? focal.source : 'default' };
}

/** Share (0..1) of the focus box that lies inside the window. 1 when nothing was asked to be kept. */
export function coverage(win: Box, focus: Box | null): number {
  if (!focus) return 1;
  const w = Math.min(win.x + win.w, focus.x + focus.w) - Math.max(win.x, focus.x);
  const h = Math.min(win.y + win.h, focus.y + focus.h) - Math.max(win.y, focus.y);
  return w > 0 && h > 0 ? (w * h) / (focus.w * focus.h) : 0;
}

export interface Plan {
  /** Window in pixels of the upright photo. */
  crop: Box;
  /** Share of the focus box inside the window (1 = all of it). */
  kept: number;
  /** Output size: the slot's size, or smaller when the window has fewer pixels. Never enlarged. */
  out: { w: number; h: number };
  /** The focus box as fractions of the output frame, when there is one (for the safe-zone check). */
  focusInOut: Box | null;
}

export function plan(imgW: number, imgH: number, size: { w: number; h: number }, focus: Box | null): Plan {
  const crop = computeCrop(imgW, imgH, size.w, size.h, focus);
  // No enlarging: a small photo gives a small file, and the size rules say so honestly.
  const k = Math.min(1, crop.w / size.w, crop.h / size.h);
  const out = k === 1 ? { ...size } : { w: Math.max(1, Math.round(size.w * k)), h: Math.max(1, Math.round(size.h * k)) };
  let focusInOut: Box | null = null;
  if (focus) {
    const x1 = Math.max(0, (focus.x - crop.x) / crop.w);
    const y1 = Math.max(0, (focus.y - crop.y) / crop.h);
    const x2 = Math.min(1, (focus.x + focus.w - crop.x) / crop.w);
    const y2 = Math.min(1, (focus.y + focus.h - crop.y) / crop.h);
    if (x2 > x1 && y2 > y1) focusInOut = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  return { crop, kept: coverage(crop, focus), out, focusInOut };
}
