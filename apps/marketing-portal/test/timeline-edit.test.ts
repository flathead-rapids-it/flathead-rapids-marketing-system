import { clipEnd, type BeatClip } from '../lib/beat-grid';
import { dropIndex, liftDecision, edgeScrollDelta, trimReadout, endLimit, lenForSeconds, nearestBeat, removeClip, isGapless, moveClip, snapTo, swapPhotos, trimEdge } from '../lib/timeline-edit';

// 24 beats, 500 ms apart.
const beats = Array.from({ length: 24 }, (_, i) => i * 500);
const clips = (): BeatClip[] => [
  { photoId: 'a', startBeat: 0, lenBeats: 4 },
  { photoId: 'b', startBeat: 4, lenBeats: 2 },
  { photoId: 'c', startBeat: 6, lenBeats: 6 },
];
const total = (c: BeatClip[]) => clipEnd(c[c.length - 1]);

describe('trimEdge end', () => {
  it('ripple: longer clip shifts later ones and grows the total', () => {
    const r = trimEdge(clips(), 1, 'end', 8, 'ripple', 24);
    expect(r.blocked).toBeUndefined();
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 4], [4, 4], [8, 6]]);
    expect(total(r.clips)).toBe(14);
  });
  it('ripple: shorter clip pulls later ones in', () => {
    const r = trimEdge(clips(), 0, 'end', 2, 'ripple', 24);
    expect(r.clips.map((c) => c.startBeat)).toEqual([0, 2, 4]);
    expect(total(r.clips)).toBe(10);
  });
  it('roll: the next clip gives or takes, total stays', () => {
    const r = trimEdge(clips(), 0, 'end', 5, 'roll', 24);
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 5], [5, 1], [6, 6]]);
    expect(total(r.clips)).toBe(12);
  });
  it('roll: refuses to shrink the neighbour under 1 beat', () => {
    const r = trimEdge(clips(), 0, 'end', 6, 'roll', 24);
    expect(r.blocked).toBeDefined();
    expect(r.clips).toEqual(clips());
  });
  it('last clip ripples even in roll mode', () => {
    const r = trimEdge(clips(), 2, 'end', 14, 'roll', 24);
    expect(r.clips[2].lenBeats).toBe(8);
    expect(total(r.clips)).toBe(14);
  });
  it('never makes a clip shorter than 1 beat', () => {
    expect(trimEdge(clips(), 1, 'end', 4, 'ripple', 24).blocked).toBeDefined();
  });
  it('stops at the cap and says so', () => {
    const r = trimEdge(clips(), 2, 'end', 20, 'ripple', 24, 15);
    expect(r.blocked).toBe('The Reel cannot be longer than that.');
    expect(trimEdge(clips(), 2, 'end', 15, 'ripple', 24, 15).blocked).toBeUndefined();
  });
  it('rejects a clip that does not exist', () => {
    expect(trimEdge(clips(), 5, 'end', 3, 'ripple', 24).blocked).toBeDefined();
  });
});

describe('trimEdge start', () => {
  it('ripple: the cut moves, the clip keeps its length, later clips shift', () => {
    const r = trimEdge(clips(), 1, 'start', 5, 'ripple', 24);
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 5], [5, 2], [7, 6]]);
  });
  it('roll: the cut moves, total stays', () => {
    const r = trimEdge(clips(), 1, 'start', 5, 'roll', 24);
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 5], [5, 1], [6, 6]]);
  });
  it('the first clip has no start edge', () => {
    expect(trimEdge(clips(), 0, 'start', 1, 'ripple', 24).blocked).toBeDefined();
  });
});

describe('endLimit', () => {
  it('uses the grid end when nothing is lower', () => {
    expect(endLimit(beats, 0)).toEqual({ maxEndBeat: 23, reason: null });
  });
  it('stops at the analysed song end', () => {
    expect(endLimit(beats, 0, 5200)).toEqual({ maxEndBeat: 10, reason: 'song' });
  });
  it('stops at 90 s', () => {
    const long = Array.from({ length: 400 }, (_, i) => i * 500);
    expect(endLimit(long, 0)).toEqual({ maxEndBeat: 180, reason: 'reel' });
    expect(endLimit(long, 1000)).toEqual({ maxEndBeat: 182, reason: 'reel' });
  });
  it('names the Reel limit on a tie and handles an empty grid', () => {
    const long = Array.from({ length: 400 }, (_, i) => i * 500);
    expect(endLimit(long, 0, 90_000).reason).toBe('reel');
    expect(endLimit([], 0)).toEqual({ maxEndBeat: 0, reason: null });
  });
});

describe('moveClip', () => {
  it('moves a clip with its length and keeps the total', () => {
    const r = moveClip(clips(), 2, 0);
    expect(r.map((c) => [c.photoId, c.startBeat, c.lenBeats])).toEqual([['c', 0, 6], ['a', 6, 4], ['b', 10, 2]]);
    expect(total(r)).toBe(12);
    expect(isGapless(r)).toBe(true);
  });
  it('moves later', () => {
    expect(moveClip(clips(), 0, 2).map((c) => c.photoId)).toEqual(['b', 'c', 'a']);
  });
  it('keeps the first start beat', () => {
    const c = clips().map((x) => ({ ...x, startBeat: x.startBeat + 2 }));
    expect(moveClip(c, 1, 0)[0].startBeat).toBe(2);
  });
  it('ignores a no-op or out of range move (same array)', () => {
    const c = clips();
    expect(moveClip(c, 1, 1)).toBe(c);
    expect(moveClip(c, 1, 9)).toBe(c);
  });
});

describe('swapPhotos and dropIndex', () => {
  it('swaps pictures, times stay', () => {
    const r = swapPhotos(clips(), 0, 2);
    expect(r.map((c) => [c.photoId, c.startBeat, c.lenBeats])).toEqual([['c', 0, 4], ['b', 4, 2], ['a', 6, 6]]);
  });
  it('picks the slot whose middle was passed', () => {
    const t = [{ startMs: 0, endMs: 2000 }, { startMs: 2000, endMs: 3000 }, { startMs: 3000, endMs: 6000 }];
    expect([dropIndex(t, 0), dropIndex(t, 999), dropIndex(t, 1000), dropIndex(t, 2600), dropIndex(t, 5000)]).toEqual([0, 0, 0, 1, 2]);
  });
});

describe('edgeScrollDelta and trimReadout', () => {
  it('scrolls only near the edges, faster deeper in', () => {
    expect(edgeScrollDelta(500, 0, 1000)).toBe(0);
    expect(edgeScrollDelta(40, 0, 1000)).toBeLessThan(0);
    expect(edgeScrollDelta(0, 0, 1000)).toBe(-18);
    expect(edgeScrollDelta(1000, 0, 1000)).toBe(18);
    expect(Math.abs(edgeScrollDelta(40, 0, 1000))).toBeLessThan(Math.abs(edgeScrollDelta(10, 0, 1000)));
  });
  it('does not scroll in a lane too narrow for two zones', () => {
    expect(edgeScrollDelta(5, 0, 80)).toBe(0);
  });
  it('writes the readout', () => {
    expect(trimReadout(1, 4000, 27500)).toBe('+1 beat · 4.0 s · Total 27.5 s');
    expect(trimReadout(-3, 1500, 20000)).toBe('−3 beats · 1.5 s · Total 20.0 s');
    expect(trimReadout(0, 1000, 5000)).toBe('no change · 1.0 s · Total 5.0 s');
  });
});

describe('removeClip, nearestBeat, lenForSeconds', () => {
  it('removes a clip and closes the gap', () => {
    const r = removeClip(clips(), 1);
    expect(r.clips.map((c) => [c.photoId, c.startBeat, c.lenBeats])).toEqual([['a', 0, 4], ['c', 4, 6]]);
    expect(isGapless(r.clips)).toBe(true);
  });
  it('refuses to remove the only clip or a missing one', () => {
    expect(removeClip([clips()[0]], 0).blocked).toBeDefined();
    expect(removeClip(clips(), 7).blocked).toBeDefined();
  });
  it('finds the nearest beat, with the song offset', () => {
    expect(nearestBeat(beats, 0, 1240)).toBe(2);
    expect(nearestBeat(beats, 500, 1240)).toBe(3);
    expect(nearestBeat([], 0, 10)).toBeNull();
  });
  it('turns seconds into whole beats, at least 1', () => {
    expect(lenForSeconds(clips(), 1, 2, beats, 0)).toBe(4); // starts at beat 4 (2.0 s), ends near 4.0 s = beat 8
    expect(lenForSeconds(clips(), 1, 0.1, beats, 0)).toBe(1);
    expect(lenForSeconds(clips(), 1, -1, beats, 0)).toBeNull();
    expect(lenForSeconds(clips(), 9, 2, beats, 0)).toBeNull();
  });
});

describe('liftDecision', () => {
  it('mouse lifts after 6 px', () => {
    expect(liftDecision('mouse', 3, 0)).toBe('wait');
    expect(liftDecision('mouse', 7, 10)).toBe('lift');
    expect(liftDecision('pen', 7, 10)).toBe('lift');
  });
  it('a finger needs a hold; moving first is a scroll', () => {
    expect(liftDecision('touch', 2, 100)).toBe('wait');
    expect(liftDecision('touch', 2, 400)).toBe('lift');
    expect(liftDecision('touch', 30, 100)).toBe('cancel');
    expect(liftDecision('touch', 30, 500)).toBe('lift');
  });
});

describe('snapTo', () => {
  it('picks the nearest inside the tolerance, else null', () => {
    expect(snapTo(1010, [500, 1000, 1500], 50)).toBe(1000);
    expect(snapTo(1200, [500, 1000, 1500], 50)).toBeNull();
    expect(snapTo(10, [], 50)).toBeNull();
  });
  it('a tie goes to the earlier candidate', () => {
    expect(snapTo(1250, [1500, 1000], 300)).toBe(1000);
  });
});
