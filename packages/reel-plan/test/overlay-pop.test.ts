import { overlayScale, popMs, POP_MS } from '../src/overlays.js';

const o = { kind: 'stamp' as const, start_ms: 1000, end_ms: 3000, motion: 'pop-in' as const };

describe('overlayScale (pop-in)', () => {
  it('is 1 without pop-in and for frames', () => {
    expect(overlayScale({ ...o, motion: undefined }, 1000)).toBe(1);
    expect(overlayScale({ ...o, motion: 'none' }, 1000)).toBe(1);
    expect(overlayScale({ ...o, kind: 'frame' }, 1000)).toBe(1);
  });
  it('starts at 0, overshoots a little, then settles at 1', () => {
    expect(overlayScale(o, 1000)).toBe(0);
    const peak = Math.max(...Array.from({ length: 36 }, (_, i) => overlayScale(o, 1000 + i * 10)));
    expect(peak).toBeGreaterThan(1.04);
    expect(peak).toBeLessThan(1.12);
    expect(overlayScale(o, 1000 + POP_MS)).toBeCloseTo(1, 9);
    expect(overlayScale(o, 2500)).toBe(1);
  });
  it('shortens for a very short overlay', () => {
    expect(popMs({ start_ms: 0, end_ms: 200 })).toBe(100);
  });
});
