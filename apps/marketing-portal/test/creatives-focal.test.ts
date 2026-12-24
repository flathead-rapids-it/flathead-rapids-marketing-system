import { clampBox, MIN_SIDE, moveBox, nudge, resizeBy, resizeCorner, sameBox } from '../components/creatives/focal';

const B = { x: 0.3, y: 0.2, w: 0.4, h: 0.3 };
const inside = (b: { x: number; y: number; w: number; h: number }) => b.x >= 0 && b.y >= 0 && b.x + b.w <= 1 + 1e-9 && b.y + b.h <= 1 + 1e-9 && b.w >= MIN_SIDE && b.h >= MIN_SIDE;

describe('focal box maths', () => {
  it('drags the body without changing the size, and stops at the edges', () => {
    expect(moveBox(B, 0.1, 0.1)).toEqual({ x: 0.4, y: 0.3, w: 0.4, h: 0.3 });
    expect(moveBox(B, 5, 5)).toEqual({ x: 0.6, y: 0.7, w: 0.4, h: 0.3 });
    expect(moveBox(B, -5, -5)).toEqual({ x: 0, y: 0, w: 0.4, h: 0.3 });
  });
  it('resizes from a corner and keeps the opposite corner still', () => {
    const r = resizeCorner(B, 'se', 0.1, 0.1);
    expect(r).toEqual({ x: 0.3, y: 0.2, w: 0.5, h: 0.4 });
    const n = resizeCorner(B, 'nw', 0.1, 0.05);
    expect(n.x + n.w).toBeCloseTo(0.7);
    expect(n.y + n.h).toBeCloseTo(0.5);
  });
  it('never goes under the minimum side or outside the picture, even when a corner is dragged across', () => {
    for (const c of ['nw', 'ne', 'sw', 'se'] as const) {
      for (const d of [-9, -0.3, 0.3, 9]) expect(inside(resizeCorner(B, c, d, -d))).toBe(true);
    }
    expect(resizeCorner(B, 'se', -9, -9).w).toBe(MIN_SIDE);
  });
  it('nudges one percent a step and stops at the edge', () => {
    expect(nudge(B, 'left').x).toBeCloseTo(0.29);
    expect(nudge(B, 'down').y).toBeCloseTo(0.21);
    expect(nudge({ x: 0, y: 0, w: 0.4, h: 0.3 }, 'left').x).toBe(0);
  });
  it('grows and shrinks around the centre', () => {
    const g = resizeBy(B, 0.1);
    expect(g.x + g.w / 2).toBeCloseTo(0.5);
    expect(g.w).toBeCloseTo(0.5);
    expect(inside(resizeBy(B, -5))).toBe(true);
    expect(inside(resizeBy(B, 5))).toBe(true);
  });
  it('compares boxes and clamps a wild one', () => {
    expect(sameBox(B, { ...B })).toBe(true);
    expect(sameBox(B, { ...B, x: 0.31 })).toBe(false);
    expect(inside(clampBox({ x: -1, y: 2, w: 9, h: 0 }))).toBe(true);
  });
});
