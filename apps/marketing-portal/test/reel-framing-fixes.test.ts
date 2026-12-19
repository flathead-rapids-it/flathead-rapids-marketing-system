import type { BeatGridData, FullPlan } from '../lib/api';
import { beatTimesReel, videoPlanRequest } from '../lib/beat-plan';
import { motionAsMove, presetMove, withFrames, parseFramesMove } from '../lib/reel-frames';
import { parseReopen } from '../lib/reel-reopen';
import { addRamp, hasPlanErrors, rampsOf, resizeRamp, removeRamp, type Edit } from '../lib/speed-edit';
import { slideshowSpec } from '../lib/reels';
/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { plan: makePlan } = require('../../../packages/reel-plan/src/index') as { plan: (r: any) => any };

const move = { from: { cx: 0.4, cy: 0.5, zoom: 1.5 }, to: { cx: 0.6, cy: 0.5, zoom: 1.5 }, ease: 'out' as const };

describe('reopen keeps the framing (S2-2)', () => {
  it('plain Reel: reads spec.frames for photos in the Reel', () => {
    const r = parseReopen({ kind: 'slideshow', spec: { photos: [{ variant_id: 'a', ms: 3000 }, { variant_id: 'b', ms: 3000 }], motion: 'pan', fade_ms: 300, frames: { a: move, zz: move, b: { from: 1 } } } } as never);
    expect(r?.frames).toEqual({ a: move });
    expect(r?.motion).toBe('pan');
  });
  it('beat Reel: own moves come back by photo and the Reel-wide motion is not read from a framed clip 0', () => {
    const clip = (id: string, start: number, motion: unknown) => ({ photo_id: id, start_beat_idx: start, length_beats: 4, motion, transition_in: { type: 'cut', ms: 0 } });
    const r = parseReopen({ kind: 'slideshow', spec: { beat: { plan: { clips: [clip('a', 0, { type: 'frames', ...move }), clip('b', 4, { type: 'zoom_in', from: 1, to: 1.08 })] } } } } as never);
    expect(r?.frames).toEqual({ a: move });
    expect(r?.motion).toBe('zoom_in');
    const all = parseReopen({ kind: 'slideshow', spec: { beat: { plan: { clips: [clip('a', 0, { type: 'frames', ...move }), clip('b', 4, { type: 'frames', ...move })] } } } } as never);
    expect(Object.keys(all?.frames ?? {})).toEqual(['a', 'b']);
  });
  it('a sent Reel reads back the same', () => {
    const photos = [{ assetId: 'x', variantId: 'a', name: 'a', thumbUrl: null }, { assetId: 'y', variantId: 'b', name: 'b', thumbUrl: null }];
    const s = slideshowSpec(photos, [3000, 3000], 'zoom_in', 0, {}, { a: move });
    expect(parseReopen({ kind: 'slideshow', spec: s.spec } as never)?.frames).toEqual({ a: move });
  });
  it('withFrames output reads back through parseFramesMove', () => {
    const body = withFrames({ plan: { clips: [{ photo_id: 'a', motion: { type: 'still' } }] } }, { a: move });
    expect(parseFramesMove((body.plan as { clips: { motion: unknown }[] }).clips[0].motion)).toEqual(move);
  });
});

describe('Reel-wide Pan as a move (S3-2)', () => {
  it('uses the clamped window the render uses (0.463 to 0.537), the same as the Pan preset', () => {
    const m = motionAsMove('pan');
    const p = presetMove('pan_lr', 'normal');
    expect(m.from.cx).toBeCloseTo(p.from.cx, 3);
    expect(m.to.cx).toBeCloseTo(p.to.cx, 3);
  });
});

const beats = Array.from({ length: 160 }, (_, i) => i * 500);
const grid = {
  schema: 'beat-grid/1', status: 'ready', audio_id: '77', analyzer_version: 1, analyzed_to_ms: 80_000, bpm: 120, beats_per_bar: 4, first_stable_beat_idx: 0,
  beats_ms: beats, strength: beats.map(() => 50), downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), sections: [], drops: [],
  confidence: { overall: 0.9, label: 'good', half_double_risk: false }, wave: { hop_ms: 20, peak_b64: 'AA==', low_b64: 'AA==' },
} as unknown as BeatGridData;
const request = videoPlanRequest(grid, 120_000, 'calm', { unit: 'bar', custom: 4 }, 0, 20_000);
const base = makePlan(request) as FullPlan;
const reelBeats = beatTimesReel(grid.beats_ms, 0);
const ok = (e: Edit): FullPlan => { if ('error' in e) throw new Error(e.error); return e.plan; };
const empty = () => rampsOf(base).reduce((p, r) => removeRamp(p, r.id), base);

describe('speed lane edits', () => {
  it('S3-5: add on an empty lane before the first beat is 4 beats, not the whole Reel', () => {
    const p = ok(addRamp(empty(), 0, reelBeats.map((b) => b + 250)));
    const [r] = rampsOf(p);
    expect(r.end_ms - r.start_ms).toBeLessThanOrEqual(2100);
    expect(r.end_ms - r.start_ms).toBeGreaterThan(1500);
  });
  it('S3-6: an edge that meets a neighbour says so', () => {
    let p = empty();
    p = ok(addRamp(p, 0, reelBeats));
    p = ok(addRamp(p, 4000, reelBeats));
    const [a, b] = rampsOf(p);
    const e = resizeRamp(p, a.id, 'end', b.end_ms, null);
    expect('note' in e && e.note).toMatch(/next speed change/);
    const free = resizeRamp(p, a.id, 'end', a.end_ms + 100, null);
    expect('note' in free && free.note).toBeFalsy();
  });
  it('S3-4: a plan with errors blocks Make the Reel', () => {
    expect(hasPlanErrors({ errors: [{ code: 'source_too_short' }] })).toBe(true);
    expect(hasPlanErrors({ errors: [] })).toBe(false);
    expect(hasPlanErrors(null)).toBe(false);
  });
});
