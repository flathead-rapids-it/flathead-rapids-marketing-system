/** Focal box maths. Boxes are fractions (0..1) of the picture: x, y is the top-left corner. Pure, so tests run in node. */
import type { Box } from './slots';

export const MIN_SIDE = 0.05;
export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Keeps a box inside the picture and at least MIN_SIDE on each side. */
export function clampBox(b: Box): Box {
  const w = clamp(b.w, MIN_SIDE, 1);
  const h = clamp(b.h, MIN_SIDE, 1);
  return { x: r4(clamp(b.x, 0, 1 - w)), y: r4(clamp(b.y, 0, 1 - h)), w: r4(w), h: r4(h) };
}

/** Drag the body: the box moves, its size stays. */
export const moveBox = (b: Box, dx: number, dy: number): Box => clampBox({ ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) });

/** Drag one corner: the opposite corner stays where it is. */
export function resizeCorner(b: Box, corner: Corner, dx: number, dy: number): Box {
  let l = b.x, t = b.y, r = b.x + b.w, bt = b.y + b.h;
  if (corner === 'nw' || corner === 'sw') l = clamp(l + dx, 0, r - MIN_SIDE);
  else r = clamp(r + dx, l + MIN_SIDE, 1);
  if (corner === 'nw' || corner === 'ne') t = clamp(t + dy, 0, bt - MIN_SIDE);
  else bt = clamp(bt + dy, t + MIN_SIDE, 1);
  return clampBox({ x: l, y: t, w: r - l, h: bt - t });
}

export type Dir = 'left' | 'right' | 'up' | 'down';
export const NUDGE = 0.01;
export const nudge = (b: Box, dir: Dir, step = NUDGE): Box =>
  moveBox(b, dir === 'left' ? -step : dir === 'right' ? step : 0, dir === 'up' ? -step : dir === 'down' ? step : 0);

/** Grow or shrink around the centre by `step` of the picture on each axis. */
export function resizeBy(b: Box, step: number): Box {
  const w = clamp(b.w + step, MIN_SIDE, 1);
  const h = clamp(b.h + step, MIN_SIDE, 1);
  return clampBox({ x: b.x - (w - b.w) / 2, y: b.y - (h - b.h) / 2, w, h });
}

export const sameBox = (a: Box, b: Box): boolean => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k as keyof Box] - b[k as keyof Box]) < 1e-6);
export const boxText = (b: Box): string => `${Math.round(b.x * 100)}% across, ${Math.round(b.y * 100)}% down, ${Math.round(b.w * 100)}% wide, ${Math.round(b.h * 100)}% tall`;
