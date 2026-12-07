import {
  allowedCuts, barBeat, beatKinds, clampCustom, clampZoom, clipTimes, commit, cutRange, cutAnnouncement, cutValueText, decodeWave, goodCutBeats, gridSummary,
  centreMs, defaultZoom, handleHitWidth, nudgeCut, nudgeTarget, preciseClock, scrollForMs, handleKey, moveCut, msToPx, nearestCut, pxToMs, redo, reorderPhotos, setLength, snapBeats, startHistory, totalMs, undo, HISTORY_LIMIT, type BeatClip,
} from '../lib/beat-grid';

// 24 beats, 500 ms apart (120 BPM), bar starts at 0, 4, 8, ...
const beats = Array.from({ length: 24 }, (_, i) => i * 500);
const downbeats = [0, 4, 8, 12, 16, 20];
const clips = (): BeatClip[] => [
  { photoId: 'a', startBeat: 0, lenBeats: 4 },
  { photoId: 'b', startBeat: 4, lenBeats: 4 },
  { photoId: 'c', startBeat: 8, lenBeats: 4 },
];

describe('time and pixels', () => {
  it('converts both ways', () => {
    expect(msToPx(2500, 80)).toBe(200);
    expect(pxToMs(200, 80)).toBe(2500);
  });
  it('keeps zoom in range and survives NaN', () => {
    expect(clampZoom(1)).toBe(20);
    expect(clampZoom(99999)).toBe(3000);
    expect(clampZoom(NaN)).toBe(80);
  });
});

describe('labels', () => {
  it('numbers bars and beats from 1', () => {
    expect(barBeat(0, downbeats)).toEqual({ bar: 1, beat: 1 });
    expect(barBeat(6, downbeats)).toEqual({ bar: 2, beat: 3 });
    expect(barBeat(2, [3, 7])).toEqual({ bar: 0, beat: 3 });
  });
  it('writes the screen reader text', () => {
    expect(cutValueText(12400, 25, 4, [0, 4, 8, 12, 16, 20, 24])).toBe('12.4 seconds, bar 7, beat 2, 4 beats long');
    expect(cutValueText(0, 0, 1, [0])).toContain('1 beat long');
  });
  it('announces a moved cut', () => {
    expect(cutAnnouncement(2, 6, 1, 2, 4, 2400, 28800)).toBe('Cut 2 moved to bar 6 beat 1. Photo 2 is now 4 beats, 2.4 seconds. Total 28.8 seconds.');
  });
  it('marks downbeats, strong beats and weak beats', () => {
    const strength = beats.map((_, i) => (i % 4 === 2 ? 90 : 10));
    const k = beatKinds({ beats_ms: beats, strength, downbeats });
    expect(k[0]).toBe('downbeat');
    expect(k[2]).toBe('strong');
    expect(k[1]).toBe('weak');
  });
  it('picks the top 20% as good cuts, favouring a drop', () => {
    const g = { beats_ms: beats, strength: beats.map(() => 10), downbeats, sections: [], drops: [{ t_ms: 3500, beat_idx: 7, kind: 'drop' as const, strength: 90 }] };
    const good = goodCutBeats(g);
    expect(good.has(7)).toBe(true);
    expect(good.size).toBe(Math.floor(beats.length * 0.2));
  });
  it('summarises the grid in one line', () => {
    const t = gridSummary({ bpm: 99.4, confidence: { overall: 0.9, label: 'good', half_double_risk: false }, sections: [1, 2, 3].map((i) => ({ start_ms: i, end_ms: i, energy: 'low' as const, change_strength: 0 })), drops: [{ t_ms: 18200, beat_idx: 31, kind: 'drop', strength: 80 }] });
    expect(t).toBe('99 BPM, beat match good, 3 sections, one drop at 0:18');
  });
  it('decodes wave bytes and ignores bad input', () => {
    expect(Array.from(decodeWave(Buffer.from([1, 2, 255]).toString('base64')))).toEqual([1, 2, 255]);
    expect(decodeWave(undefined).length).toBe(0);
    expect(decodeWave('%%%').length).toBe(0);
  });
});

describe('snap', () => {
  it('gives beats per step', () => {
    expect(snapBeats({ unit: '2', custom: 3 }, downbeats)).toBe(2);
    expect(snapBeats({ unit: 'bar', custom: 3 }, downbeats)).toBe(4);
    expect(snapBeats({ unit: 'bar', custom: 3 }, [])).toBe(4);
    expect(snapBeats({ unit: 'custom', custom: 99 }, downbeats)).toBe(16);
    expect(clampCustom(0)).toBe(1);
  });
  it('lists allowed cuts counted from the first downbeat, never beat 0', () => {
    expect(allowedCuts(12, [0, 4, 8], 4)).toEqual([4, 8]);
    expect(allowedCuts(8, [1, 5], 2)).toEqual([1, 3, 5, 7]);
    expect(allowedCuts(4, [0], 1)).toEqual([1, 2, 3]);
  });
  it('finds the nearest allowed beat, earlier on a tie', () => {
    expect(nearestCut(2100, beats, [4, 8])).toBe(4);
    expect(nearestCut(1000, beats, [1, 3])).toBe(1);
    expect(nearestCut(0, beats, [])).toBeNull();
  });
});

describe('clip times', () => {
  it('starts the first clip at 0 and subtracts the offset', () => {
    expect(clipTimes(clips(), beats, 0).map((t) => [t.startMs, t.endMs])).toEqual([[0, 2000], [2000, 4000], [4000, 6000]]);
    expect(clipTimes(clips(), beats, 500)[1]).toEqual({ startMs: 1500, endMs: 3500 });
    expect(totalMs(clips(), beats, 0)).toBe(6000);
  });
});

describe('moveCut', () => {
  it('trim moves only the two neighbours', () => {
    const r = moveCut(clips(), 1, 6, false, beats.length);
    expect(r.blocked).toBeUndefined();
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 6], [6, 2], [8, 4]]);
  });
  it('ripple shifts every later clip and keeps their lengths', () => {
    const r = moveCut(clips(), 1, 6, true, beats.length);
    expect(r.clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 6], [6, 4], [10, 4]]);
  });
  it('blocks a move that makes a photo shorter than 1 beat', () => {
    expect(moveCut(clips(), 1, 8, false, beats.length).blocked).toMatch(/after/);
    expect(moveCut(clips(), 1, 0, false, beats.length).blocked).toMatch(/before/);
  });
  it('blocks a ripple past the end of the grid', () => {
    expect(moveCut(clips(), 1, 12, true, 20).blocked).toMatch(/end/);
  });
  it('does not change the input and ignores a move to the same beat', () => {
    const c = clips();
    moveCut(c, 1, 6, true, 24);
    expect(c[1].startBeat).toBe(4);
    expect(moveCut(c, 1, 4, false, 24).clips).toBe(c);
    expect(moveCut(c, 0, 2, false, 24).blocked).toBeDefined();
  });
});

describe('cutRange', () => {
  it('trim stays between the neighbours, ripple may run to the end of the grid', () => {
    expect(cutRange(clips(), 1, false, 24)).toEqual([1, 7]);
    expect(cutRange(clips(), 2, true, 24)).toEqual([5, 8 + (23 - 12)]);
  });
  it('collapses to the current beat when nothing fits', () => {
    expect(cutRange([{ photoId: 'a', startBeat: 0, lenBeats: 1 }, { photoId: 'b', startBeat: 1, lenBeats: 1 }], 1, false, 24)).toEqual([1, 1]);
  });
  it('every end of the range is a move moveCut accepts', () => {
    const [lo, hi] = cutRange(clips(), 1, false, 24);
    expect(moveCut(clips(), 1, lo, false, 24).blocked).toBeUndefined();
    expect(moveCut(clips(), 1, hi, false, 24).blocked).toBeUndefined();
    const [rlo, rhi] = cutRange(clips(), 1, true, 24);
    expect(moveCut(clips(), 1, rlo, true, 24).blocked).toBeUndefined();
    expect(moveCut(clips(), 1, rhi, true, 24).blocked).toBeUndefined();
  });
});

describe('setLength and reorder', () => {
  it('lengthens a clip and shifts later ones', () => {
    expect(setLength(clips(), 0, 6, 24).clips.map((c) => [c.startBeat, c.lenBeats])).toEqual([[0, 6], [6, 4], [10, 4]]);
  });
  it('refuses 0 beats and a run past the end', () => {
    expect(setLength(clips(), 0, 0, 24).blocked).toBeDefined();
    expect(setLength(clips(), 2, 20, 24).blocked).toMatch(/end/);
  });
  it('moves a photo and keeps the cut beats', () => {
    const r = reorderPhotos(clips(), 0, 2);
    expect(r.map((c) => c.photoId)).toEqual(['b', 'c', 'a']);
    expect(r.map((c) => c.startBeat)).toEqual([0, 4, 8]);
    expect(reorderPhotos(clips(), 1, 1)).toEqual(clips());
  });
});

describe('undo and redo', () => {
  it('walks back and forward, and a new change clears redo', () => {
    let h = startHistory(1);
    h = commit(h, 2);
    h = commit(h, 3);
    h = undo(h);
    expect(h.present).toBe(2);
    h = redo(h);
    expect(h.present).toBe(3);
    h = undo(undo(h));
    h = commit(h, 9);
    expect(h.future).toEqual([]);
    expect(redo(h).present).toBe(9);
  });
  it('keeps 50 steps and ignores a no-op', () => {
    let h = startHistory(0);
    for (let i = 1; i <= 60; i++) h = commit(h, i);
    expect(h.past.length).toBe(HISTORY_LIMIT);
    expect(commit(h, h.present)).toBe(h);
    expect(undo(startHistory(0)).present).toBe(0);
  });
});

describe('handle keys', () => {
  it('maps arrows to one snap step and shift to one bar', () => {
    expect(handleKey('ArrowRight', false, 2, 4)).toEqual({ move: 2 });
    expect(handleKey('ArrowLeft', true, 2, 4)).toEqual({ move: -4 });
    expect(handleKey('Home', false, 2, 4)).toEqual({ jump: 'start' });
    expect(handleKey('End', false, 2, 4)).toEqual({ jump: 'end' });
    expect(handleKey('Escape', false, 2, 4)).toEqual({ cancel: true });
    expect(handleKey('x', false, 2, 4)).toBeNull();
  });
});

describe('phone timeline helpers (M5)', () => {
  it('shows about 8 s on a phone and never zooms past 80 px/s', () => {
    expect(defaultZoom(343)).toBeCloseTo(42.875);
    expect(defaultZoom(1200)).toBe(80);
    expect(defaultZoom(0)).toBe(20);
  });
  it('maps the centre line to a time and back', () => {
    expect(centreMs(80, 80, 60000)).toBe(1000);
    expect(centreMs(-5, 80, 60000)).toBe(0);
    expect(centreMs(99999, 80, 5000)).toBe(5000);
    expect(scrollForMs(1000, 80)).toBe(80);
  });
  it('nudges a cut by beats inside its range', () => {
    const range = [5, 6, 7, 8, 9];
    expect(nudgeTarget(7, 1, range)).toBe(8);
    expect(nudgeTarget(7, -4, range)).toBe(5);
    expect(nudgeTarget(9, 1, range)).toBeNull();
    expect(nudgeTarget(5, -4, range)).toBeNull();
    expect(nudgeTarget(7, 4, range)).toBe(9);
    expect(nudgeTarget(7, 1, [])).toBeNull();
  });
  it('moves at least one allowed place when the wanted beat is not allowed', () => {
    expect(nudgeTarget(4, 1, [2, 4, 6])).toBe(6);
    expect(nudgeTarget(4, -1, [2, 4, 6])).toBe(2);
  });
  it('shrinks the touch area of crowded handles, never under 16 px', () => {
    expect(handleHitWidth(200)).toBe(44);
    expect(handleHitWidth(20)).toBe(20);
    expect(handleHitWidth(3)).toBe(16);
  });
  it('writes a precise clock', () => {
    expect(preciseClock(4000)).toBe('0:04.00');
    expect(preciseClock(83450)).toBe('1:23.45');
  });
});

describe('nudgeCut (M5)', () => {
  it('moves a cut one beat and says what changed', () => {
    const r = nudgeCut(clips(), 1, 1, false, beats, downbeats, 0);
    expect(r.blocked).toBeUndefined();
    expect(r.clips[0].lenBeats).toBe(5);
    expect(r.clips[1]).toEqual({ photoId: 'b', startBeat: 5, lenBeats: 3 });
    expect(r.text).toBe('Cut 1 moved to bar 2 beat 2. Photo 2 is now 3 beats, 1.5 seconds. Total 6.0 seconds.');
  });
  it('stops at the limit and gives a reason', () => {
    const r = nudgeCut(clips(), 1, 4, false, beats, downbeats, 0);
    expect(r.clips[1].startBeat).toBe(7);
    const end = nudgeCut(r.clips, 1, 1, false, beats, downbeats, 0);
    expect(end.blocked).toBe('That cut cannot move any further.');
    expect(nudgeCut(clips(), 0, 1, false, beats, downbeats, 0).blocked).toBe('There is no cut there.');
  });
});
