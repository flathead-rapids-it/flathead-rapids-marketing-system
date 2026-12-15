import { readFileSync } from 'fs';
import { join } from 'path';
import { MAX_REEL_MS, trimEdited, videoSetEnd, videoSetStart, videoSlip, videoSpec, videoTrimEdge } from '../lib/reels';

const D = 120_000;
const crop = { x: 0, y: 0, w: 360, h: 640 };

describe('block edges give the same start and end as the old sliders', () => {
  const starts = [0, 1000, 12_300, 29_900, 119_900, 200_000];
  const wins = [{ startMs: 0, endMs: 30_000 }, { startMs: 10_000, endMs: 14_000 }, { startMs: 100_000, endMs: 119_000 }];
  it('start edge', () => {
    for (const w of wins) for (const s of starts) {
      const slider = videoSetStart(w, s, D);
      const block = videoTrimEdge(w, 'start', s, D).win;
      if (slider.endMs - slider.startMs <= MAX_REEL_MS) expect(block).toEqual(slider);
    }
  });
  it('end edge', () => {
    for (const w of wins) for (const e of [0, 5000, 31_000, 60_000, 119_900, 150_000]) {
      const slider = videoSetEnd(w, e, D);
      const block = videoTrimEdge(w, 'end', e, D).win;
      if (slider.endMs - slider.startMs <= MAX_REEL_MS) expect(block).toEqual(slider);
    }
  });
  it('the request body is the same either way', () => {
    const w = { startMs: 4000, endMs: 20_000 };
    const viaSlider = videoSetEnd(videoSetStart(w, 5000, D), 25_000, D);
    const b1 = videoTrimEdge(w, 'start', 5000, D).win;
    const viaBlock = videoTrimEdge(b1, 'end', 25_000, D).win;
    expect(videoSpec('a', viaBlock.startMs, viaBlock.endMs, crop)).toEqual(videoSpec('a', viaSlider.startMs, viaSlider.endMs, crop));
  });
});

describe('videoTrimEdge limits', () => {
  it('stops the end where the video ends and says so', () => {
    const r = videoTrimEdge({ startMs: 40_000, endMs: 70_000 }, 'end', D + 5000, D);
    expect(r.win.endMs).toBe(D);
    expect(r.blocked).toBe('This video ends here.');
  });
  it('caps the clip at 90 s from either edge', () => {
    const a = videoTrimEdge({ startMs: 10_000, endMs: 20_000 }, 'end', 110_000, D);
    expect(a.win).toEqual({ startMs: 10_000, endMs: 10_000 + MAX_REEL_MS });
    expect(a.blocked).toMatch(/90 s at most/);
    const b = videoTrimEdge({ startMs: 50_000, endMs: 110_000 }, 'start', 0, D);
    expect(b.win).toEqual({ startMs: 20_000, endMs: 110_000 });
  });
  it('snaps to 0.1 s, or a frame with a smaller step', () => {
    expect(videoTrimEdge({ startMs: 0, endMs: 10_000 }, 'end', 5040, D).win.endMs).toBe(5000);
    expect(videoTrimEdge({ startMs: 0, endMs: 10_000 }, 'end', 5040, D, 1000 / 30).win.endMs).toBe(5033);
  });
});

describe('videoSlip', () => {
  it('moves both ends and keeps the length', () => {
    expect(videoSlip({ startMs: 10_000, endMs: 20_000 }, 2540, D).win).toEqual({ startMs: 12_500, endMs: 22_500 });
  });
  it('stops at the start and at the end of the video', () => {
    const a = videoSlip({ startMs: 1000, endMs: 11_000 }, -5000, D);
    expect(a.win).toEqual({ startMs: 0, endMs: 10_000 });
    expect(a.blocked).toBe('This is the start of the video.');
    const b = videoSlip({ startMs: 100_000, endMs: 118_000 }, 9000, D);
    expect(b.win).toEqual({ startMs: 102_000, endMs: 120_000 });
    expect(b.blocked).toBe('This video ends here.');
  });
});

describe('B1 source', () => {
  const lane = readFileSync(join(__dirname, '../components/beat/VideoClipLane.tsx'), 'utf8');
  const trim = readFileSync(join(__dirname, '../components/ReelTrim.tsx'), 'utf8');
  it('lane: pointer events, slider handles, 44 px targets, Wait after 3 s, no max width', () => {
    expect(lane).toContain('setPointerCapture');
    expect(lane).toContain('onPointerCancel');
    expect(lane).toContain('role="slider"');
    expect(lane).toContain('w-11');
    expect(lane).toContain('STRIP_SLOW_MS = 3000');
    expect(lane).toContain('<Wait');
    expect(lane).not.toMatch(/max-w-/);
  });
  it('trim: sliders and ID stay, and both use the shared functions', () => {
    expect(trim).toContain('type="range"');
    expect(trim).toContain('videoSetStart');
    expect(trim).toContain('videoSetEnd');
    expect(trim).toContain('<IdChip');
    expect(trim).toContain('<VideoClipLane');
    expect(trim).toMatch(/<video[^>]*\bmuted\b/);
  });
});

describe('a moved trim drops the speed plan', () => {
  const a = { startMs: 0, endMs: 30_000, durationMs: 120_000 };
  it('only when both results come from a loaded video and start or end changed', () => {
    expect(trimEdited(null, a)).toBe(false);
    expect(trimEdited({ ...a, durationMs: null }, a)).toBe(false);
    expect(trimEdited(a, { ...a })).toBe(false);
    expect(trimEdited(a, { ...a, endMs: 25_000 })).toBe(true);
    expect(trimEdited(a, { ...a, startMs: 3600 })).toBe(true);
  });
});
