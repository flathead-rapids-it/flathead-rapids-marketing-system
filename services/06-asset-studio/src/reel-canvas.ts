// Canvas helpers (creative variants, tier B): a slideshow Reel re-rendered from its source photos at 4:5, 1:1 or 16:9.
// Pure geometry, no I/O. Each photo keeps what its 9:16 version showed: the window is cut from the ORIGINAL (never from the
// finished 9:16 file), placed on the photo's own focus, and the photo's zoom/pan points are moved into that window.
import { UNIVERSAL_SAFE_BOX } from '@frys/ad-specs';
import type { Overlay } from '@frys/reel-plan';
import { computeCrop, union, type Box } from './crop.js';
import { coverage } from './creative-render/images/window.js';
import { HEIGHT, WIDTH, type CanvasSpec, type FramesMove } from './reel-args.js';
import type { PxBox } from './reel-overlays.js';
import type { Motion } from '@frys/reel-plan';

export const MIN_SIDE = 240;
export const MAX_SIDE = 2160;
/** Overlays keep this far from every edge when the slot names no safe zone. House rule, like the 6% side margin of the universal 9:16 box. */
export const DEFAULT_MARGIN = 0.06;

/** Even whole pixels in a sane range: x264 4:2:0 needs even sides. A trust boundary: the size comes from a slot, but the render checks it again. */
export function canvasProblem(c: unknown): string | null {
  const v = c as { w?: unknown; h?: unknown } | null;
  const ok = (n: unknown) => Number.isInteger(n) && (n as number) >= MIN_SIDE && (n as number) <= MAX_SIDE && (n as number) % 2 === 0;
  return v && ok(v.w) && ok(v.h) ? null : `The picture size must be even whole pixels from ${MIN_SIDE} to ${MAX_SIDE}`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
type Frac = { x: number; y: number; w: number; h: number };

/** Where overlays may sit on this canvas, as fractions. A bad or missing box falls back to the default inset. */
export function targetSafeBox(c: CanvasSpec): Frac {
  const s = c.safe;
  const good = s && [s.x, s.y, s.w, s.h].every((n) => Number.isFinite(n)) && s.w > 0 && s.h > 0 && s.x >= 0 && s.y >= 0 && s.x + s.w <= 1.0001 && s.y + s.h <= 1.0001;
  return good ? { x: s.x, y: s.y, w: s.w, h: s.h } : { x: DEFAULT_MARGIN, y: DEFAULT_MARGIN, w: 1 - 2 * DEFAULT_MARGIN, h: 1 - 2 * DEFAULT_MARGIN };
}

/** The target box in pixels of the canvas. */
export const safeBoxPx = (c: CanvasSpec): PxBox => {
  const f = targetSafeBox(c);
  return { x: Math.round(f.x * c.w), y: Math.round(f.y * c.h), w: Math.round(f.w * c.w), h: Math.round(f.h * c.h) };
};

/**
 * Moves overlays placed for the 9:16 picture into the target's safe box. The 9:16 safe box maps onto the target box (centre by position inside
 * the box, clamped when it was outside), and sizes scale by one factor so shapes keep their look and still fit both ways. Frames cover the
 * whole picture and are left alone. The render shrinks any overlay that is still too big (drawOverlay with a box).
 */
export function layoutOverlays(overlays: Overlay[] | undefined, c: CanvasSpec): Overlay[] {
  const sb = UNIVERSAL_SAFE_BOX;
  const tb = targetSafeBox(c);
  const k = Math.min((tb.w * c.w) / (sb.w * WIDTH), (tb.h * c.h) / (sb.h * HEIGHT));
  return (overlays ?? []).map((o) => {
    if (o.kind === 'frame') return o;
    const u = clamp((o.x - sb.x) / sb.w, 0, 1);
    const v = clamp((o.y - sb.y) / sb.h, 0, 1);
    return { ...o, x: tb.x + u * tb.w, y: tb.y + v * tb.h, width: clamp((o.width * WIDTH * k) / c.w, 0.001, 1) };
  });
}

export interface Face { left: number; top: number; width: number; height: number }

/**
 * The window of the original (pixels) for one photo on this canvas. `story` is the 9:16 window the manager's framing was made on
 * (the Reel's own crop, else the Story post image's crop). Focus = faces whose centre is inside `story` (people cropped out stay out),
 * else `story` itself. computeCrop keeps that focus inside the window when it fits.
 */
export function photoWindow(imgW: number, imgH: number, canvas: { w: number; h: number }, story: Box, faces: Face[]): Box {
  return computeCrop(imgW, imgH, canvas.w, canvas.h, union(facesInStory(imgW, imgH, story, faces)) ?? story);
}

/** The faces (pixels) whose centre is inside the 9:16 window: the people this photo shows. */
export function facesInStory(imgW: number, imgH: number, story: Box, faces: Face[]): Box[] {
  return faces
    .map((f): Box => ({ x: f.left * imgW, y: f.top * imgH, w: f.width * imgW, h: f.height * imgH }))
    .filter((b) => b.w > 0 && b.h > 0 && b.x + b.w / 2 >= story.x && b.x + b.w / 2 <= story.x + story.w && b.y + b.h / 2 >= story.y && b.y + b.h / 2 <= story.y + story.h);
}

/** Share (0..1) of the people of this photo that the window keeps. 1 when no face is inside the 9:16 window. H4: a face wider than the window is cut, and this says so. */
export function photoKept(imgW: number, imgH: number, story: Box, win: Box, faces: Face[]): number {
  const f = union(facesInStory(imgW, imgH, story, faces));
  return f ? coverage(win, f) : 1;
}

/** A point of the 9:16 picture (fractions) as a point of the window (fractions), clamped to the window. */
export function mapPoint(p: { x: number; y: number }, story: Box, win: Box): { x: number; y: number } {
  return { x: clamp((story.x + p.x * story.w - win.x) / win.w, 0, 1), y: clamp((story.y + p.y * story.h - win.y) / win.h, 0, 1) };
}

/** Per-photo zoom and pan (plan type 'frames') moved into the window. Zoom stays: the move still pushes in and out by the same amount. */
export function mapFrames(m: FramesMove, story: Box, win: Box): FramesMove {
  const f = (b: FramesMove['from']) => { const p = mapPoint({ x: b.cx, y: b.cy }, story, win); return { cx: p.x, cy: p.y, zoom: b.zoom }; };
  return { from: f(m.from), to: f(m.to), ease: m.ease };
}

/** The same for a beat plan clip motion (zoom_in anchor, pan from/to, frames from/to). */
export function mapMotion(m: Motion, story: Box, win: Box): Motion {
  switch (m.type) {
    case 'zoom_in': return { ...m, anchor: mapPoint(m.anchor, story, win) };
    case 'pan': return { ...m, from: mapPoint(m.from, story, win), to: mapPoint(m.to, story, win) };
    case 'frames': { const r = mapFrames(m, story, win); return { ...m, from: r.from, to: r.to }; }
    default: return m;
  }
}
