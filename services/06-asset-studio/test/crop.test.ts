import { computeCrop, union, validateRect, PRESETS, type Box } from '../src/crop';

const inside = (c: Box, w: number, h: number) =>
  c.x >= 0 && c.y >= 0 && c.x + c.w <= w && c.y + c.h <= h && c.w >= 1 && c.h >= 1;
const holds = (c: Box, f: Box) => f.x >= c.x && f.y >= c.y && f.x + f.w <= c.x + c.w && f.y + f.h <= c.y + c.h;

describe('computeCrop', () => {
  it('centres on a face at the left edge of a wide photo (square)', () => {
    const face = { x: 100, y: 500, w: 200, h: 200 };
    const c = computeCrop(4000, 3000, 1080, 1080, face);
    expect(c).toEqual({ x: 0, y: 0, w: 3000, h: 3000 });
    expect(holds(c, face)).toBe(true);
  });

  it('keeps a face at the right edge inside the window', () => {
    const face = { x: 3700, y: 1000, w: 200, h: 200 };
    const c = computeCrop(4000, 3000, 1080, 1080, face);
    expect(c.x + c.w).toBe(4000);
    expect(holds(c, face)).toBe(true);
  });

  it('keeps a face at the top inside a tall story window', () => {
    const face = { x: 1000, y: 0, w: 400, h: 400 };
    const c = computeCrop(3000, 3000, 1080, 1920, face);
    expect(c.h).toBe(3000);
    expect(c.w).toBe(1688);
    expect(holds(c, face)).toBe(true);
  });

  it('keeps a face at the top of a tall photo in a wide window', () => {
    const face = { x: 500, y: 10, w: 300, h: 300 };
    const c = computeCrop(2000, 3000, 1200, 630, face);
    expect(c.y).toBe(0);
    expect(holds(c, face)).toBe(true);
  });

  it('holds several faces when they fit together', () => {
    const faces = [{ x: 600, y: 800, w: 150, h: 150 }, { x: 1500, y: 900, w: 150, h: 150 }];
    const f = union(faces)!;
    const c = computeCrop(4000, 3000, 1080, 1350, f);
    expect(holds(c, f)).toBe(true);
    expect(inside(c, 4000, 3000)).toBe(true);
  });

  it('centres on the group when faces are too far apart to all fit', () => {
    const f = union([{ x: 0, y: 1000, w: 100, h: 100 }, { x: 3900, y: 1000, w: 100, h: 100 }])!;
    const c = computeCrop(4000, 3000, 1080, 1080, f);
    expect(inside(c, 4000, 3000)).toBe(true);
    expect(c.x).toBe(500);
  });

  it('centres across when nothing was found', () => {
    expect(computeCrop(4000, 3000, 1080, 1080, null)).toEqual({ x: 500, y: 0, w: 3000, h: 3000 });
  });

  it('puts the window on the upper third when nothing was found and the crop is shorter', () => {
    const c = computeCrop(3000, 3000, 1200, 630, null);
    expect(c.h).toBe(1575);
    expect(c.y).toBe(Math.round(3000 * 0.4 - 1575 / 2));
    expect(c.y).toBeGreaterThan(0);
    expect(c.y + c.h).toBeLessThan(3000);
  });

  it('works on a tiny image', () => {
    const c = computeCrop(10, 8, 1080, 1920, null);
    expect(inside(c, 10, 8)).toBe(true);
    expect(computeCrop(1, 1, 1200, 630, null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('works on an extreme aspect ratio', () => {
    for (const [w, h] of [[10000, 100], [100, 10000]]) {
      for (const p of PRESETS) {
        const c = computeCrop(w, h, p.width, p.height, { x: w / 2, y: h / 2, w: 5, h: 5 });
        expect(inside(c, w, h)).toBe(true);
      }
    }
  });

  it('clamps a focus box that sticks out past the image', () => {
    const c = computeCrop(2000, 1000, 1080, 1080, { x: 1900, y: 900, w: 500, h: 500 });
    expect(inside(c, 2000, 1000)).toBe(true);
  });

  it('rejects zero sizes', () => {
    expect(() => computeCrop(0, 10, 1, 1, null)).toThrow(RangeError);
  });
});

describe('validateRect', () => {
  it('accepts a rectangle of the right shape inside the image', () => {
    expect(validateRect({ x: 0, y: 0, w: 1080, h: 1080 }, 2000, 2000, 1080, 1080)).toBeNull();
  });
  it('rejects the wrong shape, out-of-bounds and fractions', () => {
    expect(validateRect({ x: 0, y: 0, w: 1000, h: 900 }, 2000, 2000, 1080, 1080)).toMatch(/shape/);
    expect(validateRect({ x: 1500, y: 0, w: 1000, h: 1000 }, 2000, 2000, 1080, 1080)).toMatch(/inside/);
    expect(validateRect({ x: 0.5, y: 0, w: 10, h: 10 }, 2000, 2000, 1, 1)).toMatch(/whole/);
    expect(validateRect({ x: 0, y: 0, w: 0, h: 5 }, 2000, 2000, 1, 1)).toMatch(/whole/);
  });
  it('rejects a crop under 64x64 source pixels, accepts exactly 64', () => {
    expect(validateRect({ x: 0, y: 0, w: 1, h: 1 }, 2000, 2000, 1080, 1080)).toMatch(/too small.*64x64/);
    expect(validateRect({ x: 0, y: 0, w: 63, h: 63 }, 2000, 2000, 1080, 1080)).toMatch(/too small/);
    expect(validateRect({ x: 0, y: 0, w: 64, h: 64 }, 2000, 2000, 1080, 1080)).toBeNull();
  });
  it('accepts the exact story shape and rounding of one pixel, refuses a 1% skew', () => {
    expect(validateRect({ x: 0, y: 0, w: 1080, h: 1920 }, 3000, 3000, 1080, 1920)).toBeNull();
    expect(validateRect({ x: 0, y: 0, w: 64, h: 114 }, 3000, 3000, 1080, 1920)).toBeNull();
    expect(validateRect({ x: 0, y: 0, w: 1000, h: 1778 }, 3000, 3000, 1080, 1920)).toBeNull();
    // 0.4% off: the old 1% rule let this through and the render trimmed it silently.
    expect(validateRect({ x: 0, y: 0, w: 1000, h: 1770 }, 3000, 3000, 1080, 1920)).toMatch(/shape/);
    // A square box is never a story.
    expect(validateRect({ x: 0, y: 0, w: 1000, h: 1000 }, 3000, 3000, 1080, 1920)).toMatch(/shape/);
  });
  it('every auto crop passes the check for every preset', () => {
    for (const p of PRESETS) {
      for (const [w, h] of [[4000, 3000], [3000, 4000], [4032, 3024], [1000, 1000]]) {
        expect(validateRect(computeCrop(w, h, p.width, p.height, null), w, h, p.width, p.height)).toBeNull();
      }
    }
  });
});
