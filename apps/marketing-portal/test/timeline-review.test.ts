import { clipEnd, nudgeCut, type BeatClip } from '../lib/beat-grid';
import { moveClip, removeClip } from '../lib/timeline-edit';
import { clipKeys, deleteKeyApplies, dwellScroll, editCap, EDGE_DWELL_MS, gapPx, ghostDx, resolveSel, setLengthCapped } from '../lib/timeline-fixes';
import { handleHitWidth } from '../lib/beat-grid';

// 200 beats, 500 ms apart: 100 s of grid. The 90 s limit is beat 180.
const beats = Array.from({ length: 200 }, (_, i) => i * 500);
const mk = (...lens: number[]): BeatClip[] => {
  let s = 0;
  return lens.map((l, i) => { const c = { photoId: String.fromCharCode(97 + i), startBeat: s, lenBeats: l }; s += l; return c; });
};
const end = (c: BeatClip[]) => clipEnd(c[c.length - 1]);

describe('F1 lengths respect the 90 s cap', () => {
  const clips = mk(60, 60, 50); // ends at beat 170 = 85 s
  const cap = editCap(clips, beats, 0, null);
  it('the cap is the 90 s beat', () => expect(cap).toBe(180));
  it('a length field cannot push the Reel past 90 s', () => {
    const r = setLengthCapped(clips, 2, 100, beats.length, cap); // photo 3 would end at beat 220
    expect(r.blocked).toBe('The Reel cannot be longer than that.');
    expect(r.clips).toBe(clips);
  });
  it('Longer on an early photo is blocked when the total would pass the cap', () => {
    expect(setLengthCapped(clips, 0, 71, beats.length, cap).blocked).toBeDefined();
    expect(setLengthCapped(clips, 0, 65, beats.length, cap).blocked).toBeUndefined();
  });
  it('shorter still works', () => expect(end(setLengthCapped(clips, 2, 10, beats.length, cap).clips)).toBe(130));
  it('a Reel already past the cap can still be shortened, not lengthened', () => {
    const over = mk(100, 100);
    const c = editCap(over, beats, 0, null);
    expect(c).toBe(200);
    expect(setLengthCapped(over, 1, 120, 300, c).blocked).toBeDefined();
    expect(setLengthCapped(over, 1, 50, 300, c).blocked).toBeUndefined();
  });
  it('the song end counts too', () => {
    expect(editCap(mk(10, 10), beats, 0, 30_000)).toBe(60);
  });
  it('nudging a cut in ripple mode stops at the cap', () => {
    const c = mk(100, 79); // ends at 179
    const cap2 = editCap(c, beats, 0, null) + 1; // 180 + 1
    expect(end(nudgeCut(c, 1, 3, true, beats, [], 0, beats.length).clips)).toBe(182); // before: no cap
    expect(end(nudgeCut(c, 1, 3, true, beats, [], 0, cap2).clips)).toBe(180); // stops at the 90 s beat
    expect(nudgeCut(mk(100, 80), 1, 1, true, beats, [], 0, cap2).blocked).toBeDefined(); // already at the cap
  });
});

describe('F2 stable keys', () => {
  it('a move keeps each photo\'s key', () => {
    const a = mk(2, 2, 2);
    const keys = new Map(a.map((c, i) => [c.photoId, clipKeys(a)[i]]));
    const moved = moveClip(a, 0, 2);
    clipKeys(moved).forEach((k, i) => expect(k).toBe(keys.get(moved[i].photoId)));
  });
  it('a repeated photo gets distinct keys', () => {
    const a: BeatClip[] = [{ photoId: 'x', startBeat: 0, lenBeats: 1 }, { photoId: 'y', startBeat: 1, lenBeats: 1 }, { photoId: 'x', startBeat: 2, lenBeats: 1 }];
    const k = clipKeys(a);
    expect(new Set(k).size).toBe(3);
    expect(k[0]).toBe('x');
  });
});

describe('F9 selection follows the photo', () => {
  const a = mk(2, 2, 2); // a b c
  it('same index and photo: unchanged', () => expect(resolveSel(a, 1, 'b')).toBe(1));
  it('after a move the selection follows the photo', () => expect(resolveSel(moveClip(a, 1, 0), 1, 'b')).toBe(0));
  it('after Undo of a removal it finds the photo again', () => {
    const removed = removeClip(a, 0).clips;
    expect(resolveSel(removed, 0, 'a')).toBeNull(); // gone
    expect(resolveSel(a, 0, 'a')).toBe(0);
  });
  it('nothing selected', () => expect(resolveSel(a, null, null)).toBeNull());
  it('index past the end', () => expect(resolveSel(a, 5, 'c')).toBe(2));
});

describe('F12 Delete only on the photo or a non-control', () => {
  it('on a photo block', () => expect(deleteKeyApplies({ tag: 'DIV', role: 'button', inClipBlock: true })).toBe(true));
  it('not on a Done button', () => expect(deleteKeyApplies({ tag: 'BUTTON', role: null, inClipBlock: false })).toBe(false));
  it('not in a field or on a slider', () => {
    expect(deleteKeyApplies({ tag: 'INPUT', role: null, inClipBlock: false })).toBe(false);
    expect(deleteKeyApplies({ tag: 'DIV', role: 'slider', inClipBlock: false })).toBe(false);
  });
  it('on plain page space', () => expect(deleteKeyApplies({ tag: 'DIV', role: null, inClipBlock: false })).toBe(true));
});

describe('F11 reorder ghost and edge scroll', () => {
  it('the ghost keeps up with the lane scrolling under the finger', () => {
    expect(ghostDx(300, 200, 0, 0)).toBe(100);
    expect(ghostDx(300, 200, 240, 0)).toBe(340);
    expect(ghostDx(300, 200, 240, 240)).toBe(100);
  });
  it('edge scroll waits for a short dwell', () => {
    expect(dwellScroll(8, 1000, 1000 + EDGE_DWELL_MS - 1)).toBe(0);
    expect(dwellScroll(8, 1000, 1000 + EDGE_DWELL_MS)).toBe(8);
    expect(dwellScroll(0, 1000, 5000)).toBe(0);
    expect(dwellScroll(8, null, 5000)).toBe(0);
  });
});

describe('F10 the last cut handle leaves room for the end handle', () => {
  it('a 1-beat last photo (24 px) gives the cut handle at most that gap', () => {
    const before = handleHitWidth(Math.min(100 - 60, Infinity)); // old: no end handle in the gap
    const after = handleHitWidth(gapPx(60, 100, 124));
    expect(before).toBe(40);
    expect(after).toBe(24);
  });
});
