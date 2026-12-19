import { LOOK_NAMES, applyLook, applyLookToData, lookMatrix, LOOKS, readLook } from '../src/looks';

describe('looks', () => {
  it('none leaves a pixel alone and black and white makes grey', () => {
    expect(applyLook('none', 10, 200, 90)).toEqual([10, 200, 90]);
    const [r, g, b] = applyLook('bw', 200, 40, 90);
    expect(Math.abs(r - g)).toBeLessThan(1e-9);
    expect(Math.abs(g - b)).toBeLessThan(1e-9);
  });
  it('every colour matrix keeps grey as grey in its sum, and stays inside 0..255', () => {
    for (const k of Object.values(LOOKS)) for (const row of lookMatrix(k)) expect(row.reduce((a, v) => a + v, 0)).toBeCloseTo(1, 9);
    for (const n of LOOK_NAMES) for (const v of [0, 128, 255]) for (const p of applyLook(n, v, 255 - v, v)) { expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(255); }
  });
  it('warm moves red up and blue down, cool the other way, faded lifts black', () => {
    expect(applyLook('warm', 128, 128, 128)[0]).toBeGreaterThan(applyLook('warm', 128, 128, 128)[2]);
    expect(applyLook('cool', 128, 128, 128)[2]).toBeGreaterThan(applyLook('cool', 128, 128, 128)[0]);
    expect(applyLook('faded', 0, 0, 0)[0]).toBeGreaterThan(8);
  });
  it('applyLookToData changes RGB and keeps alpha', () => {
    const d = new Uint8ClampedArray([200, 40, 90, 77]);
    applyLookToData('vivid', d);
    expect(d[3]).toBe(77);
    expect(d[0]).not.toBe(200);
  });
  it('readLook falls back to none', () => {
    expect(readLook('warm')).toBe('warm');
    expect(readLook('neon')).toBe('none');
    expect(readLook(undefined)).toBe('none');
  });
});
