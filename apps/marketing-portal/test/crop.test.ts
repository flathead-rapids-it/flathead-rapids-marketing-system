import { aspectOf, clampRect, fullRect, moveRect, nudge, resizeRect, scaleRect } from '../lib/crop';

const W = 4000;
const H = 3000;
const SQ = 1;
const FEED = aspectOf(1200, 630);
const STORY = aspectOf(1080, 1920);
const ratio = (r: { w: number; h: number }) => r.w / r.h;

describe('clampRect', () => {
  it('keeps the rectangle inside the image', () => {
    expect(clampRect({ x: -50, y: 5000, w: 1000, h: 1000 }, W, H, SQ)).toEqual({ x: 0, y: 2000, w: 1000, h: 1000 });
  });
  it('locks the aspect ratio by fixing the height from the width', () => {
    const r = clampRect({ x: 0, y: 0, w: 1200, h: 50 }, W, H, FEED);
    expect(r.h).toBe(Math.round(1200 / FEED));
  });
  it('shrinks a too-big crop to the largest that fits', () => {
    expect(clampRect({ x: 0, y: 0, w: 9000, h: 9000 }, W, H, SQ)).toEqual({ x: 0, y: 0, w: 3000, h: 3000 });
    const s = clampRect({ x: 0, y: 0, w: 9000, h: 9000 }, W, H, STORY);
    expect(s.h).toBeLessThanOrEqual(H);
    expect(Math.abs(ratio(s) - STORY)).toBeLessThan(0.01);
  });
  it('does not let the crop shrink below the minimum', () => {
    expect(clampRect({ x: 0, y: 0, w: 5, h: 5 }, W, H, SQ).w).toBe(64);
  });
});

describe('fullRect', () => {
  it('is the biggest centred crop', () => {
    expect(fullRect(W, H, SQ)).toEqual({ x: 500, y: 0, w: 3000, h: 3000 });
  });
});

describe('moveRect', () => {
  it('stops at every edge', () => {
    const r = { x: 100, y: 100, w: 1000, h: 1000 };
    expect(moveRect(r, -500, -500, W, H)).toMatchObject({ x: 0, y: 0 });
    expect(moveRect(r, 99999, 99999, W, H)).toMatchObject({ x: 3000, y: 2000 });
  });
});

describe('resizeRect', () => {
  const r = { x: 1000, y: 1000, w: 800, h: 800 };
  it('keeps the opposite corner fixed and the aspect locked', () => {
    const n = resizeRect(r, 'se', 2400, 1900, W, H, SQ);
    expect(n).toEqual({ x: 1000, y: 1000, w: 1400, h: 1400 });
  });
  it('grows toward the top-left from the bottom-right anchor', () => {
    const n = resizeRect(r, 'nw', 500, 500, W, H, SQ);
    expect(n).toEqual({ x: 500, y: 500, w: 1300, h: 1300 });
  });
  it('cannot grow past the image edge', () => {
    const n = resizeRect(r, 'se', 99999, 99999, W, H, SQ);
    expect(n.x + n.w).toBeLessThanOrEqual(W);
    expect(n.y + n.h).toBeLessThanOrEqual(H);
    expect(n.w).toBe(n.h);
  });
  it('keeps a non-square aspect within 1%', () => {
    const n = resizeRect({ x: 0, y: 0, w: 600, h: Math.round(600 / FEED) }, 'se', 2000, 900, W, H, FEED);
    expect(Math.abs(ratio(n) - FEED) / FEED).toBeLessThan(0.01);
  });
});

describe('scaleRect and nudge', () => {
  const r = { x: 1000, y: 1000, w: 800, h: 800 };
  it('scales around the centre', () => {
    expect(scaleRect(r, 100, W, H, SQ)).toEqual({ x: 950, y: 950, w: 900, h: 900 });
  });
  it('moves with arrow keys, bigger with shift', () => {
    expect(nudge(r, 'ArrowRight', false, W, H, SQ)).toMatchObject({ x: 1040 });
    expect(nudge(r, 'ArrowRight', true, W, H, SQ)).toMatchObject({ x: 1200 });
    expect(nudge(r, 'ArrowUp', false, W, H, SQ)).toMatchObject({ y: 960 });
  });
  it('ignores other keys', () => {
    expect(nudge(r, 'a', false, W, H, SQ)).toBeNull();
  });
});
