import { clipTimes, msToPos, posToMs, pxToMs, type BeatClip } from '../lib/beat-grid';
import { slideshowBeatBody } from '../lib/beat-plan';
import { parseReopen } from '../lib/reel-reopen';
import { dragPos, freeRange, freeStepMs, isFreeDrag, MIN_FREE_MS, trimEdge, trimReadout } from '../lib/timeline-edit';

// 24 beats, 500 ms apart; Reel time 0 is file time 0.
const beats = Array.from({ length: 24 }, (_, i) => i * 500);
const clips = (): BeatClip[] => [
  { photoId: 'a', startBeat: 0, lenBeats: 4 },
  { photoId: 'b', startBeat: 4, lenBeats: 2 },
  { photoId: 'c', startBeat: 6, lenBeats: 6 },
];
const all = Array.from({ length: 23 }, (_, i) => i + 1);
const fg = { beatsMs: beats, offsetMs: 0 };
const Z = 100; // px per second: 1 px = 10 ms

describe('Snap and Alt', () => {
  it('a drag is free when Snap is off or Alt is held', () => {
    expect(isFreeDrag(true, false)).toBe(false);
    expect(isFreeDrag(false, false)).toBe(true);
    expect(isFreeDrag(true, true)).toBe(true);
    expect(isFreeDrag(false, true)).toBe(true);
  });
  it('step is 10 ms, or one pixel when that is coarser', () => {
    expect(freeStepMs(1000)).toBe(10);
    expect(freeStepMs(3000)).toBe(10);
    expect(freeStepMs(80)).toBe(12.5);
    expect(freeStepMs(20)).toBe(50);
  });
});

describe('dragPos', () => {
  it('Snap on gives a whole beat', () => {
    // 3.337 s is between beat 6 (3000) and beat 7 (3500)
    expect(dragPos(333.7, Z, 0, beats, all, [1, 20], false)).toBe(7);
  });
  it('Snap off gives a time that is not a beat', () => {
    const p = dragPos(333.7, Z, 0, beats, all, [1, 20], true)!;
    expect(Number.isInteger(p)).toBe(false);
    expect(posToMs(p, beats)).toBeCloseTo(3340, 0);
  });
  it('moves in 10 ms steps at this zoom', () => {
    const a = posToMs(dragPos(300, Z, 0, beats, all, [1, 20], true)!, beats);
    const b = posToMs(dragPos(301, Z, 0, beats, all, [1, 20], true)!, beats);
    expect(b - a).toBeCloseTo(10, 5);
  });
  it('is clamped into the range', () => {
    expect(dragPos(5000, Z, 0, beats, all, [2, 9.5], true)).toBe(9.5);
    expect(dragPos(-50, Z, 0, beats, all, [2.25, 9], true)).toBe(2.25);
  });
  it('respects the file offset', () => {
    const p = dragPos(100, Z, 250, beats, all, [1, 20], true)!; // Reel 1.0 s = file 1.25 s
    expect(posToMs(p, beats)).toBeCloseTo(1250, 0);
  });
});

describe('free trim', () => {
  it('end of the last clip lands between beats (ripple)', () => {
    const r = trimEdge(clips(), 2, 'end', 13.37, 'ripple', 24, 23, fg);
    expect(r.blocked).toBeUndefined();
    const t = clipTimes(r.clips, beats, 0);
    expect(t[2].endMs).toBeCloseTo(6685, 0);
    expect(Number.isInteger(r.clips[2].lenBeats)).toBe(false);
  });
  it('a cut lands between beats and roll keeps the total', () => {
    const r = trimEdge(clips(), 1, 'start', 4.4, 'roll', 24, 23, fg);
    expect(r.blocked).toBeUndefined();
    const t = clipTimes(r.clips, beats, 0);
    expect(t[1].startMs).toBeCloseTo(2200, 0);
    expect(t[2].endMs).toBe(clipTimes(clips(), beats, 0)[2].endMs);
  });
  it('without free, a fractional target is still rounded to whole beats', () => {
    const r = trimEdge(clips(), 2, 'end', 13.4, 'ripple', 24, 23);
    expect(Number.isInteger(r.clips[2].lenBeats)).toBe(true);
  });
  it('refuses a photo under 100 ms', () => {
    const r = trimEdge(clips(), 1, 'end', 4.1, 'ripple', 24, 23, fg); // photo b would be 50 ms
    expect(r.blocked).toMatch(/shorter than 100 ms|too short/);
    expect(trimEdge(clips(), 1, 'end', 4.2, 'ripple', 24, 23, fg).blocked).toBeUndefined(); // 100 ms
  });
  it('stops at the end limit', () => {
    const r = trimEdge(clips(), 2, 'end', 18.5, 'ripple', 24, 15, fg);
    expect(r.blocked).toBe('The Reel cannot be longer than that.');
  });
  it('freeRange keeps 100 ms next to the neighbours and the beat limit', () => {
    const [lo, hi] = freeRange(2000, 3000, beats, 8);
    expect(posToMs(lo, beats)).toBeCloseTo(2000 + MIN_FREE_MS, 3);
    expect(posToMs(hi, beats)).toBeCloseTo(3000 - MIN_FREE_MS, 3);
    expect(freeRange(2000, 9000, beats, 5)[1]).toBe(5);
  });
});

describe('positions between beats', () => {
  it('round trip', () => {
    expect(posToMs(3.5, beats)).toBe(1750);
    expect(msToPos(1750, beats)).toBe(3.5);
    expect(posToMs(7, beats)).toBe(3500);
    expect(msToPos(-5, beats)).toBe(0);
    expect(msToPos(99999, beats)).toBe(23);
  });
  it('readout shows milliseconds when free', () => {
    expect(trimReadout(1.5, 2250, 9000, true)).toBe('+1.5 beats · 2.250 s · Total 9.000 s');
    expect(trimReadout(1, 2000, 9000)).toBe('+1 beat · 2.0 s · Total 9.0 s');
  });
  it('pxToMs is unchanged', () => expect(pxToMs(100, 100)).toBe(1000));
});

describe('the plan keeps a free cut', () => {
  const grid = { beats_ms: beats, strength: beats.map(() => 1), downbeats: [0, 4, 8, 12, 16, 20], sections: [], drops: [], bpm: 120, confidence: { label: 'good', score: 1 }, first_stable_beat_idx: 0, analyzed_to_ms: 11500, audio_id: 'x' } as never;
  it('writes whole beat numbers and exact frames, and reopens at the same time', () => {
    const free = trimEdge(clips(), 1, 'start', 4.4, 'roll', 24, 23, fg).clips; // cut at 2200 ms
    const body = slideshowBeatBody(grid, free, 'calm', { unit: '1', custom: 4 }, 0, 0, 'still');
    const pc = (body.plan as { clips: { start_beat_idx: number; length_beats: number; start_ms: number }[] }).clips;
    expect(pc.every((c) => Number.isInteger(c.start_beat_idx) && Number.isInteger(c.length_beats))).toBe(true);
    expect(pc[1].start_ms).toBe(2200);
    const back = parseReopen({ kind: 'slideshow', spec: { beat: body } } as never)!;
    expect(clipTimes(back.clips!, beats, 0)[1].startMs).toBeGreaterThan(2150);
    expect(clipTimes(back.clips!, beats, 0)[1].startMs).toBeLessThan(2250);
    expect(Number.isInteger(back.clips![1].startBeat)).toBe(false);
  });
});
