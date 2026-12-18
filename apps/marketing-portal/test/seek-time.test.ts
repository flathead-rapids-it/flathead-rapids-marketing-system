import { nudgePlayhead, seekTimeAt } from '../lib/timeline-edit';

const beatsMs = Array.from({ length: 24 }, (_, i) => 1000 + i * 500); // file times; Reel time 0 = file 1000 ms
const beats = { beatsMs, offsetMs: 1000 };
const base = { viewLeft: 100, scrollLeft: 0, pxPerSec: 100, maxMs: 8000 };

describe('seekTimeAt', () => {
  it('maps a pixel to a time at the zoom, free to 10 ms', () => {
    expect(seekTimeAt({ ...base, clientX: 100 + 250 })).toBe(2500);
    expect(seekTimeAt({ ...base, clientX: 100 + 253 })).toBe(2530);
  });
  it('a higher zoom makes the same pixel a shorter time', () => {
    expect(seekTimeAt({ ...base, pxPerSec: 400, clientX: 100 + 400 })).toBe(1000);
  });
  it('adds the scroll offset and removes the left padding', () => {
    expect(seekTimeAt({ ...base, scrollLeft: 300, clientX: 100 + 100 })).toBe(4000);
    expect(seekTimeAt({ ...base, scrollLeft: 0, padLeft: 50, clientX: 100 + 250 })).toBe(2000);
  });
  it('clamps to 0 and to the length', () => {
    expect(seekTimeAt({ ...base, clientX: 0 })).toBe(0);
    expect(seekTimeAt({ ...base, clientX: 100 + 99999 })).toBe(8000);
    expect(seekTimeAt({ ...base, clientX: NaN })).toBe(0);
  });
  it('snaps to the nearest beat (in Reel time) when given beats', () => {
    expect(seekTimeAt({ ...base, beats, clientX: 100 + 260 })).toBe(2500);
    expect(seekTimeAt({ ...base, beats, clientX: 100 + 20 })).toBe(0);
    expect(seekTimeAt({ ...base, beats, clientX: 100 + 760 })).toBe(7500 > 8000 ? 8000 : 7500);
  });
});

describe('nudgePlayhead', () => {
  it('steps 100 ms, Shift 1 s, Alt one frame, clamped', () => {
    expect(nudgePlayhead(1000, 1, { maxMs: 5000 })).toBe(1100);
    expect(nudgePlayhead(1000, -1, { maxMs: 5000, shift: true })).toBe(0);
    expect(nudgePlayhead(1000, 1, { maxMs: 5000, alt: true })).toBe(1033);
    expect(nudgePlayhead(4990, 1, { maxMs: 5000, shift: true })).toBe(5000);
  });
  it('goes to the next or previous beat when Snap is on', () => {
    expect(nudgePlayhead(1200, 1, { maxMs: 8000, beats })).toBe(1500);
    expect(nudgePlayhead(1200, -1, { maxMs: 8000, beats })).toBe(1000);
    expect(nudgePlayhead(0, -1, { maxMs: 8000, beats })).toBe(0);
  });
});
