import { readFileSync } from 'fs';
import { join } from 'path';
import { FRAME_MS, MAX_REEL_MS, PLAIN_DRAG_STEP_MS, parseTrimMode, plainStarts, plainTrim, slideshowTotalMs } from '../lib/reels';

describe('plainStarts', () => {
  it('starts each photo one fade before the one before ends', () => {
    expect(plainStarts([3000, 4000, 2000], 500)).toEqual([0, 2500, 6000]);
    expect(plainStarts([3000, 4000], 0)).toEqual([0, 3000]);
  });
});

describe('plainTrim', () => {
  const ms = [3000, 3000, 3000];
  it('ripple changes only this photo and the total', () => {
    const r = plainTrim(ms, 1, 4500, 'ripple', 500);
    expect(r.ms).toEqual([3000, 4500, 3000]);
    expect(slideshowTotalMs(r.ms, 500)).toBe(slideshowTotalMs(ms, 500) + 1500);
    expect(r.blocked).toBeUndefined();
  });
  it('roll keeps the total', () => {
    const r = plainTrim(ms, 0, 4000, 'roll', 500);
    expect(r.ms).toEqual([4000, 2000, 3000]);
    expect(slideshowTotalMs(r.ms, 500)).toBe(slideshowTotalMs(ms, 500));
  });
  it('roll stops when the next photo would be under 2 s, and says so', () => {
    const r = plainTrim(ms, 0, 7000, 'roll', 500);
    expect(r.ms).toEqual([4000, 2000, 3000]);
    expect(r.blocked).toMatch(/between 2 and 8 s/);
  });
  it('roll on the last photo ripples', () => {
    expect(plainTrim(ms, 2, 5000, 'roll', 500).ms).toEqual([3000, 3000, 5000]);
  });
  it('clamps to 2 and 8 s', () => {
    expect(plainTrim(ms, 0, 500, 'ripple', 500).ms[0]).toBe(2000);
    expect(plainTrim(ms, 0, 20_000, 'ripple', 500).ms[0]).toBe(8000);
  });
  it('snaps to 0.5 s, or one frame, or exact', () => {
    expect(plainTrim(ms, 0, 3240, 'ripple', 500).ms[0]).toBe(3000);
    expect(plainTrim(ms, 0, 3260, 'ripple', 500).ms[0]).toBe(3500);
    expect(plainTrim(ms, 0, 3260, 'ripple', 500, FRAME_MS).ms[0]).toBe(3267);
    expect(plainTrim(ms, 0, 3250, 'ripple', 500, 1).ms[0]).toBe(3250);
  });
  it('never takes the Reel past 90 s', () => {
    const many = Array(12).fill(8000); // 96 - 11 * 0.5 = 90.5 s: already over, no growth possible
    const eleven = [...Array(11).fill(8000), 6000];
    const total = slideshowTotalMs(eleven, 500);
    const r = plainTrim(eleven, 11, 8000, 'ripple', 500);
    expect(slideshowTotalMs(r.ms, 500)).toBeLessThanOrEqual(Math.max(MAX_REEL_MS, total));
    expect(r.blocked).toMatch(/90 s at most/);
    expect(plainTrim(many, 0, 8000, 'ripple', 500).ms[0]).toBe(8000);
  });
  it('does nothing for a bad index', () => {
    expect(plainTrim(ms, 9, 4000, 'ripple', 500).ms).toBe(ms);
  });
});

describe('SecondsTimeline source', () => {
  const src = readFileSync(join(__dirname, '../components/beat/SecondsTimeline.tsx'), 'utf8');
  it('uses pointer events, a slider handle with keyboard, a 44 px hit area, and an ID chip', () => {
    expect(src).toContain('setPointerCapture');
    expect(src).toContain('onPointerCancel');
    expect(src).toContain('role="slider"');
    expect(src).toContain('w-11');
    expect(src).toContain('<IdChip');
    expect(src).not.toMatch(/max-w-/);
  });
});

describe('SecondsTimeline markup', () => {
  it('draws one block, one end handle and a ruler tick per second step', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createElement } = require('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { renderToStaticMarkup } = require('react-dom/server');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SecondsTimeline = require('../components/beat/SecondsTimeline').default;
    const photos = [1, 2, 3].map((n) => ({ id: `p${n}`, name: `Photo ${n}`, thumbUrl: null }));
    const h = renderToStaticMarkup(createElement(SecondsTimeline, { photos, ms: [3000, 3000, 3000], fadeMs: 500, onChange: () => undefined }));
    expect((h.match(/role="slider"/g) ?? []).length).toBe(3);
    expect(h).toContain('Total 8.0 s');
    expect(h).toContain('aria-valuetext="3.0 seconds"');
  });
});

describe('plain timeline: drag step, remembered mode', () => {
  it('a drag snaps to 0.1 s, Alt (1 ms) is free', () => {
    const ms = [3000, 3000, 3000];
    expect(plainTrim(ms, 0, 3140, 'ripple', 500, PLAIN_DRAG_STEP_MS).ms[0]).toBe(3100);
    expect(plainTrim(ms, 0, 3140, 'ripple', 500, 1).ms[0]).toBe(3140);
  });
  it('the saved mode is Roll unless Ripple was chosen', () => {
    expect(parseTrimMode(null)).toBe('roll');
    expect(parseTrimMode('junk')).toBe('roll');
    expect(parseTrimMode('ripple')).toBe('ripple');
    expect(parseTrimMode('roll')).toBe('roll');
  });
});
