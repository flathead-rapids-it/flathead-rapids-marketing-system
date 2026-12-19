import type { BeatGridData, FullPlan } from '../lib/api';
import { beatTimesReel, videoPlanRequest } from '../lib/beat-plan';
import { MAX_RAMPS, addRamp, lengthText, rampsOf, removeRamp, resizeRamp, setRamp, sourceUsedMs, withRamps, type Edit } from '../lib/speed-edit';
// The real plan engine and the real plan check: an edited plan must pass them.
/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { check, plan: makePlan } = require('../../../packages/reel-plan/src/index') as { check: (r: any, p: any) => any; plan: (r: any) => any };

const beats = Array.from({ length: 160 }, (_, i) => i * 500);
const grid = {
  schema: 'beat-grid/1', status: 'ready', audio_id: '77', analyzer_version: 1, analyzed_to_ms: 80_000, bpm: 120, beats_per_bar: 4, first_stable_beat_idx: 0,
  beats_ms: beats, strength: beats.map(() => 50), downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), sections: [], drops: [],
  confidence: { overall: 0.9, label: 'good', half_double_risk: false }, wave: { hop_ms: 20, peak_b64: 'AA==', low_b64: 'AA==' },
} as unknown as BeatGridData;

const request = videoPlanRequest(grid, 120_000, 'calm', { unit: 'bar', custom: 4 }, 0, 20_000);
const base = makePlan(request) as FullPlan;
const reelBeats = beatTimesReel(grid.beats_ms, 0);
const ok = (e: Edit): FullPlan => {
  if ('error' in e) throw new Error(e.error);
  return e.plan;
};
const accounting = (p: FullPlan) => check(request, p).errors.filter((e: { code: string }) => e.code === 'source_accounting');
const used = (p: FullPlan) => sourceUsedMs(p.total_frames, rampsOf(p) as never);

// A small deterministic generator, so a failure can be repeated.
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

describe('speed lane edits', () => {
  it('starts from a planner plan that passes', () => {
    expect(base.errors).toEqual([]);
    expect(base.speed_ramps.length).toBeGreaterThan(0);
  });

  it('adds a one-bar change at 1x on the beat and keeps the source in step', () => {
    const empty = withRamps(base, []);
    const p = ok(addRamp(empty, 7300, reelBeats));
    const r = rampsOf(p)[0];
    expect([r.start_ms, r.end_ms]).toEqual([7000, 9000]);
    expect([r.speed_from, r.speed_to]).toEqual([1, 1]);
    expect(p.source?.source_used_ms).toBe(p.total_ms);
    expect(accounting(p)).toEqual([]);
  });

  it('slower means less video used, faster means more, and both pass the check', () => {
    const empty = withRamps(base, []);
    const added = ok(addRamp(empty, 7000, reelBeats));
    const id = rampsOf(added)[0].id;
    const slow = ok(setRamp(added, id, { speed_from: 0.5, speed_to: 0.5 }));
    const fast = ok(setRamp(added, id, { speed_from: 2, speed_to: 2 }));
    expect(slow.source!.source_used_ms).toBe(empty.source!.source_used_ms - 1000);
    expect(fast.source!.source_used_ms).toBe(empty.source!.source_used_ms + 2000);
    expect(accounting(slow)).toEqual([]);
    expect(accounting(fast)).toEqual([]);
    expect(lengthText(slow)).toContain('of the video');
  });

  it('keeps speeds between 0.25x and 4x and turns smooth on', () => {
    const p = ok(addRamp(withRamps(base, []), 0, reelBeats));
    const id = rampsOf(p)[0].id;
    const q = ok(setRamp(p, id, { speed_from: 9, speed_to: 0.01, easing: 'smooth' }));
    expect(rampsOf(q)[0]).toMatchObject({ speed_from: 4, speed_to: 0.25, easing: 'smooth' });
  });

  it('refuses a ninth change, a change on top of another, and a spot with no room', () => {
    let p = withRamps(base, []);
    for (let i = 0; i < MAX_RAMPS; i++) p = ok(addRamp(p, i * 2500, reelBeats));
    expect(rampsOf(p)).toHaveLength(MAX_RAMPS);
    expect(addRamp(p, 19_000, reelBeats)).toEqual({ error: expect.stringContaining('At most 8') });
    const one = ok(addRamp(withRamps(base, []), 4000, reelBeats));
    expect(addRamp(one, 4500, reelBeats)).toEqual({ error: expect.stringContaining('already has') });
  });

  it('resizes an edge to a beat and cannot cross its neighbour', () => {
    let p = ok(addRamp(withRamps(base, []), 2000, reelBeats));
    p = ok(addRamp(p, 8000, reelBeats));
    const [a] = rampsOf(p);
    const wider = ok(resizeRamp(p, a.id, 'end', 5100, reelBeats));
    expect(rampsOf(wider)[0].end_ms).toBe(5000);
    const blocked = ok(resizeRamp(p, a.id, 'end', 15_000, reelBeats));
    expect(rampsOf(blocked)[0].end_ms).toBe(8000);
    const shorter = ok(resizeRamp(p, a.id, 'start', 1100, reelBeats));
    expect(rampsOf(shorter)[0].start_ms).toBe(1000);
    expect(accounting(blocked)).toEqual([]);
  });

  it('source matches the ramps to the millisecond for 300 random edit runs', () => {
    const rand = rng(7);
    for (let run = 0; run < 300; run++) {
      let p = withRamps(base, []);
      for (let step = 0; step < 14; step++) {
        const list = rampsOf(p);
        const pick = list.length ? list[Math.floor(rand() * list.length)] : null;
        const speeds = [0.25, 0.5, 0.75, 1, 1.5, 2, 3.33, 4];
        const roll = rand();
        let e: Edit;
        if (!pick || roll < 0.3) e = addRamp(p, rand() * p.total_ms, reelBeats);
        else if (roll < 0.55) e = setRamp(p, pick.id, { speed_from: speeds[Math.floor(rand() * speeds.length)], speed_to: speeds[Math.floor(rand() * speeds.length)], easing: rand() < 0.5 ? 'smooth' : 'linear' });
        else if (roll < 0.9) e = resizeRamp(p, pick.id, rand() < 0.5 ? 'start' : 'end', rand() * p.total_ms, rand() < 0.5 ? reelBeats : null);
        else e = { plan: removeRamp(p, pick.id) };
        if ('plan' in e) p = e.plan;
        expect(p.source!.source_used_ms).toBe(used(p));
        expect(p.source!.src_end_ms - p.source!.src_start_ms).toBe(p.source!.source_used_ms);
        const checked = check(request, p);
        expect(checked.errors.filter((m: { code: string }) => ['source_accounting', 'ramps_overlap', 'too_many_ramps', 'speed_out_of_range'].includes(m.code))).toEqual([]);
      }
    }
  });
});
