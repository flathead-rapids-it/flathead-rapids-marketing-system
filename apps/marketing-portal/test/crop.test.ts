import { aspectOf, clampRect, cropNumbers, fullRect, moveRect, nudge, resizeRect, scaleRect, variantLabel } from '../lib/crop';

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

import { boxToRect, containView, pointToSource, rectToBox } from '../lib/crop';

describe('pointer to source pixel math', () => {
  const view = { left: 10.25, top: 20.5, width: 799.6, height: 599.7 };
  const nat = { w: 4032, h: 3024 };

  it('maps a box at a non-integer scale to whole pixels, edges rounded', () => {
    const r = boxToRect(view, nat, { x: 100.3, y: 50.2, w: 300.7, h: 300.7 });
    for (const v of Object.values(r)) expect(Number.isInteger(v)).toBe(true);
    const sx = nat.w / view.width;
    expect(r.x).toBe(Math.round(100.3 * sx));
    expect(r.x + r.w).toBe(Math.round((100.3 + 300.7) * sx));
  });

  it('round trip box -> rect -> box is within 0.5 display px', () => {
    for (const w of [799.6, 360.4, 1234.5]) {
      const v = { width: w, height: (w * 3) / 4 };
      const box = { x: 33.33, y: 12.7, w: 150.1, h: 120.9 };
      const back = rectToBox(v, nat, boxToRect(v, nat, box));
      const half = (0.5 * v.width) / nat.w + 1e-9; // half a source px, in display px
      expect(Math.abs(back.x - box.x)).toBeLessThanOrEqual(half);
      expect(Math.abs(back.y - box.y)).toBeLessThanOrEqual(half);
      expect(Math.abs(back.x + back.w - box.x - box.w)).toBeLessThanOrEqual(half);
      expect(Math.abs(back.y + back.h - box.y - box.h)).toBeLessThanOrEqual(half);
    }
  });

  it('uses the rotated natural size (portrait after EXIF turn)', () => {
    const r = boxToRect({ width: 300, height: 400 }, { w: 3024, h: 4032 }, { x: 0, y: 0, w: 300, h: 400 });
    expect(r).toEqual({ x: 0, y: 0, w: 3024, h: 4032 });
  });

  it('letterbox: containView removes the bars before mapping', () => {
    const v = containView({ left: 0, top: 0, width: 1000, height: 1000 }, { w: 4000, h: 2000 });
    expect(v).toEqual({ left: 0, top: 250, width: 1000, height: 500 });
    expect(pointToSource(v, { w: 4000, h: 2000 }, 500, 500)).toEqual({ x: 2000, y: 1000 });
  });

  it('stays inside the image and never has zero size', () => {
    const r = boxToRect({ width: 100, height: 100 }, { w: 1000, h: 1000 }, { x: 99.99, y: 99.99, w: 0, h: 0 });
    expect(r.w).toBeGreaterThanOrEqual(1);
    expect(r.x + r.w).toBeLessThanOrEqual(1000);
  });

  it('pointToSource uses the fractional view, not a rounded width', () => {
    expect(pointToSource(view, nat, view.left + view.width / 2, view.top).x).toBeCloseTo(2016, 6);
  });
});

describe('variant labels', () => {
  const v = { id: 'v', asset_id: 'a', preset: 'square', width: 1080, height: 1080, crop_x: 10, crop_y: 20, crop_w: 300, crop_h: 300, focus_source: 'auto', status: 'complete' } as any;
  it('shows auto and manual badges and the crop numbers', () => {
    expect(variantLabel(v)).toBe('1080×1080 · ✦ Auto crop');
    expect(variantLabel({ ...v, focus_source: 'manual', status: 'failed' })).toBe('1080×1080 · ✎ Manual crop · failed');
    expect(cropNumbers(v)).toBe('Crop: x 10, y 20, 300×300');
  });
});
