// Crop rectangle math, in source-image pixels. All results are whole numbers.

import type { Variant } from './api';
export type Rect = { x: number; y: number; w: number; h: number };
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** Smallest crop width, so a crop never shrinks to nothing. */
export const MIN_W = 64;

/** Aspect ratio (width / height) of a variant's output size. */
export const aspectOf = (width: number, height: number) => width / height;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Width limits for a crop of this aspect inside a source image. */
function widthRange(srcW: number, srcH: number, ar: number) {
  const max = Math.floor(Math.min(srcW, srcH * ar));
  return { min: Math.min(MIN_W, max), max };
}

/** Makes any rectangle valid: locked to the aspect, inside the image, not too small. */
export function clampRect(r: Rect, srcW: number, srcH: number, ar: number): Rect {
  const { min, max } = widthRange(srcW, srcH, ar);
  const w = Math.round(clamp(r.w, min, max));
  const h = Math.min(Math.round(w / ar), srcH);
  return { x: Math.round(clamp(r.x, 0, srcW - w)), y: Math.round(clamp(r.y, 0, srcH - h)), w, h };
}

/** The biggest crop of this aspect, centred. */
export function fullRect(srcW: number, srcH: number, ar: number): Rect {
  const { max } = widthRange(srcW, srcH, ar);
  return clampRect({ x: (srcW - max) / 2, y: (srcH - max / ar) / 2, w: max, h: max / ar }, srcW, srcH, ar);
}

/** Moves the crop by (dx, dy) source pixels; it stops at the image edge. */
export function moveRect(r: Rect, dx: number, dy: number, srcW: number, srcH: number): Rect {
  return { ...r, x: Math.round(clamp(r.x + dx, 0, srcW - r.w)), y: Math.round(clamp(r.y + dy, 0, srcH - r.h)) };
}

/**
 * Drags one corner to the point (px, py). The opposite corner stays put and the aspect stays locked.
 */
export function resizeRect(r: Rect, corner: Corner, px: number, py: number, srcW: number, srcH: number, ar: number): Rect {
  const east = corner === 'ne' || corner === 'se';
  const south = corner === 'sw' || corner === 'se';
  const ax = east ? r.x : r.x + r.w;
  const ay = south ? r.y : r.y + r.h;
  const dirX = east ? 1 : -1;
  const dirY = south ? 1 : -1;
  const roomW = dirX > 0 ? srcW - ax : ax;
  const roomH = dirY > 0 ? srcH - ay : ay;
  const { min } = widthRange(srcW, srcH, ar);
  const wanted = Math.max((px - ax) * dirX, (py - ay) * dirY * ar);
  const w = Math.round(clamp(wanted, min, Math.max(min, Math.min(roomW, roomH * ar))));
  const h = Math.round(w / ar);
  return clampRect({ x: dirX > 0 ? ax : ax - w, y: dirY > 0 ? ay : ay - h, w, h }, srcW, srcH, ar);
}

/** Grows (delta > 0) or shrinks the crop around its centre. */
export function scaleRect(r: Rect, delta: number, srcW: number, srcH: number, ar: number): Rect {
  const w = r.w + delta;
  return clampRect({ x: r.x - (w - r.w) / 2, y: r.y - (w / ar - r.h) / 2, w, h: w / ar }, srcW, srcH, ar);
}

/** Arrow keys move the crop, + and - resize it. Shift = bigger steps. Returns null for other keys. */
export function nudge(r: Rect, key: string, shift: boolean, srcW: number, srcH: number, ar: number): Rect | null {
  const step = Math.max(Math.round(srcW * (shift ? 0.05 : 0.01)), 1);
  switch (key) {
    case 'ArrowLeft': return moveRect(r, -step, 0, srcW, srcH);
    case 'ArrowRight': return moveRect(r, step, 0, srcW, srcH);
    case 'ArrowUp': return moveRect(r, 0, -step, srcW, srcH);
    case 'ArrowDown': return moveRect(r, 0, step, srcW, srcH);
    case '+': case '=': return scaleRect(r, step, srcW, srcH, ar);
    case '-': case '_': return scaleRect(r, -step, srcW, srcH, ar);
    default: return null;
  }
}

export const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export const toRect = (v: { crop_x: number; crop_y: number; crop_w: number; crop_h: number }): Rect => ({ x: v.crop_x, y: v.crop_y, w: v.crop_w, h: v.crop_h });

export const toCropInput = (r: Rect) => ({ crop_x: r.x, crop_y: r.y, crop_w: r.w, crop_h: r.h });

export const PRESET_LABEL = {
  facebook_feed: 'Facebook feed',
  square: 'Square (Facebook & Instagram)',
  ig_portrait: 'Instagram portrait',
  story: 'Story',
} as const;

export const PRESET_ORDER = ['facebook_feed', 'square', 'ig_portrait', 'story'] as const;

// ---- Pointer (screen) <-> source pixel math. One place, used by drag, overlay and save. ----

/** Where the photo is drawn on screen, in CSS px (fractional, from getBoundingClientRect of the <img>). */
export type View = { left: number; top: number; width: number; height: number };
export type Size = { w: number; h: number };

/** The part of an element that an object-fit: contain image really covers (letterbox removed). */
export function containView(el: View, natural: Size): View {
  const k = Math.min(el.width / natural.w, el.height / natural.h);
  const width = natural.w * k;
  const height = natural.h * k;
  return { left: el.left + (el.width - width) / 2, top: el.top + (el.height - height) / 2, width, height };
}

/**
 * A box in display px (relative to the view's top-left) -> whole source pixels.
 * x, y and the far edges are rounded; w and h come from the rounded edges, so no edge
 * is off by more than half a source pixel. `natural` is the size after EXIF rotation,
 * as the browser reports it. The result stays inside the image.
 */
export function boxToRect(view: Pick<View, 'width' | 'height'>, natural: Size, box: Rect): Rect {
  const sx = natural.w / view.width;
  const sy = natural.h / view.height;
  const x0 = clamp(Math.round(box.x * sx), 0, natural.w - 1);
  const y0 = clamp(Math.round(box.y * sy), 0, natural.h - 1);
  const x1 = clamp(Math.round((box.x + box.w) * sx), x0 + 1, natural.w);
  const y1 = clamp(Math.round((box.y + box.h) * sy), y0 + 1, natural.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Source rectangle -> box in display px (relative to the view's top-left). Inverse of boxToRect. */
export function rectToBox(view: Pick<View, 'width' | 'height'>, natural: Size, r: Rect): Rect {
  const sx = view.width / natural.w;
  const sy = view.height / natural.h;
  return { x: r.x * sx, y: r.y * sy, w: r.w * sx, h: r.h * sy };
}

/** A screen point -> source pixel position (fractional), same scale as boxToRect. */
export function pointToSource(view: View, natural: Size, clientX: number, clientY: number): { x: number; y: number } {
  return { x: ((clientX - view.left) * natural.w) / view.width, y: ((clientY - view.top) * natural.h) / view.height };
}

/** Size and crop kind line under a post image preview. */
export function variantLabel(v: Variant): string {
  return `${v.width}×${v.height} · ${v.focus_source === 'manual' ? '✎ Manual crop' : '✦ Auto crop'}${v.status !== 'complete' ? ` · ${v.status}` : ''}`;
}

/** Saved crop in source pixels, shown read-only (so a phone user can see it). */
export function cropNumbers(v: Variant): string {
  return `Crop: x ${v.crop_x}, y ${v.crop_y}, ${v.crop_w}×${v.crop_h}`;
}

/** Brings the crop editor into view and moves focus to it. Smooth scroll, unless the user asked for less motion. */
export function revealEditor(el: HTMLElement, reducedMotion: boolean): void {
  el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
}
