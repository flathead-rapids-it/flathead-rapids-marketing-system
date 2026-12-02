import { check, plan, planSchema, validate, type Plan, type PlanRequest } from '../src';
import { motionSafe } from '../src/motion';
import { makeGrid, rng } from './helpers';

// Random requests from a fixed seed. A failure prints the seed index, so the case can be replayed.
const CASES = 250;
const OK_ERRORS = new Set(['no_clips', 'no_feasible_plan', 'track_too_short', 'source_too_short', 'cut_in_avoid_range']);

function randomRequest(i: number): PlanRequest {
  const r = rng(1000 + i);
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)];
  const bpm = 70 + Math.floor(r() * 110);
  const analyzed = 20_000 + Math.floor(r() * 100_000);
  const grid = makeGrid({
    bpm,
    firstMs: 100 + Math.floor(r() * 1400),
    analyzedMs: analyzed,
    looseBeats: r() < 0.2 ? Math.floor(r() * 8) : 0,
    drops: Array.from({ length: Math.floor(r() * 4) }, () => Math.floor(r() * analyzed)),
    wobble: r() < 0.5,
    label: pick(['good', 'ok', 'low'] as const),
  });
  const ranges: [number, number][] = Array.from({ length: Math.floor(r() * 4) }, () => {
    const a = Math.floor(r() * 60_000);
    return [a, a + 300] as [number, number];
  });
  const base = {
    schema: 'reel-plan-request/1' as const,
    grid,
    style: pick(['calm', 'punchy', 'hype'] as const),
    audio_offset_ms: Math.floor(r() * 600) - 200,
    snap: { unit: pick(['auto', '1_beat', '2_beats', '4_beats', 'bar'] as const) },
    emphasize_drops: r() < 0.8,
    avoid_ranges_ms: ranges,
    ...(r() < 0.6 ? { length: { target_ms: 3000 + Math.floor(r() * 60_000) } } : {}),
  };
  if (r() < 0.7) {
    const photos = Array.from({ length: 1 + Math.floor(r() * 12) }, (_, k) => ({
      id: `ph${k}`,
      role: pick(['hero', 'normal'] as const),
      ...(r() < 0.7 ? { focus: { x: r() * 0.8, y: r() * 0.8, w: 0.05 + r() * 0.2, h: 0.05 + r() * 0.2 } } : {}),
    }));
    return { ...base, kind: 'slideshow', photos, allow_reuse: r() < 0.5, pins: r() < 0.3 ? [{ photo_id: 'ph0', min_beats: 1 + Math.floor(r() * 6) }] : [] };
  }
  const fps = pick([24, 30, 60, 120]);
  return {
    ...base,
    kind: 'video',
    video: {
      duration_ms: 5000 + Math.floor(r() * 60_000),
      fps,
      moments: r() < 0.7 ? [{ src_ms: Math.floor(r() * 30_000), importance: 3 }] : [],
      avoid_src_ranges_ms: r() < 0.5 ? [[Math.floor(r() * 30_000), 0]].map(([a]) => [a, a + 400] as [number, number]) : [],
      speed: { allow: r() < 0.9 },
    },
  };
}

const nearestBeat = (req: PlanRequest, ms: number): number => Math.min(...req.grid.beats_ms.map((b) => Math.abs(b - (req.audio_offset_ms ?? 0) - ms)));

describe('plan properties', () => {
  let planned = 0;
  for (let i = 0; i < CASES; i++) {
    it(`case ${i}`, () => {
      const req = randomRequest(i);
      const a = plan(req);
      const b = plan(req);
      // Determinism: same request, same bytes.
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(validate(planSchema, a)).toEqual([]);
      for (const e of a.errors) expect(OK_ERRORS).toContain(e.code);
      if (a.errors.length) return;
      planned++;
      assertPlan(req, a);
      // check() agrees with plan() about errors and stats.
      const c = check(req, a);
      expect(c.errors).toEqual(a.errors);
      expect(c.stats).toEqual(a.stats);
      expect(c.total_frames).toBe(a.total_frames);
    });
  }
  it('most random requests are plannable', () => {
    expect(planned).toBeGreaterThan(CASES * 0.7);
  });
});

function assertPlan(req: PlanRequest, p: Plan): void {
  // Range 3 to 90 s, and inside the analyzed part of the track.
  expect(p.total_ms).toBeGreaterThanOrEqual(3000);
  expect(p.total_ms).toBeLessThanOrEqual(90_000);
  expect(p.total_ms).toBeLessThanOrEqual(req.grid.analyzed_to_ms - (req.audio_offset_ms ?? 0) + 34);
  // Monotonic and contiguous from frame 0.
  let prev = 0;
  for (const c of p.clips) {
    expect(c.start_frame).toBe(prev);
    expect(c.end_frame).toBeGreaterThan(c.start_frame);
    prev = c.end_frame;
  }
  expect(prev).toBe(p.total_frames);
  if (req.kind === 'slideshow') {
    expect(p.clips.length).toBeLessThanOrEqual(48);
    // Every cut and the end sit on a beat (to within one frame of rounding).
    for (const c of p.clips.slice(1)) {
      expect(nearestBeat(req, c.start_ms)).toBeLessThanOrEqual(17);
      expect(req.avoid_ranges_ms!.some(([x, y]) => c.start_ms >= x && c.start_ms <= y)).toBe(false);
    }
    expect(nearestBeat(req, p.total_ms)).toBeLessThanOrEqual(17);
    // Face-safe motion.
    for (const c of p.clips) expect(motionSafe(c.motion, req.photos!.find((x) => x.id === c.photo_id)!.focus)).toBe(true);
    // Hit limits.
    const per = new Map<number, number>();
    for (const h of p.hits) {
      const k = p.clips.findIndex((c) => h.frame >= c.start_frame && h.frame < c.end_frame);
      per.set(k, (per.get(k) ?? 0) + 1);
      if (h.type === 'flash') expect(h.strength).toBeLessThanOrEqual(0.25);
    }
    for (const n of per.values()) expect(n).toBeLessThanOrEqual(3);
    const flashes = p.hits.filter((h) => h.type === 'flash').map((h) => h.frame);
    for (let k = 2; k < flashes.length; k++) expect(flashes[k] - flashes[k - 2]).toBeGreaterThanOrEqual(30);
    expect(p.speed_ramps).toEqual([]);
  } else {
    const v = req.video!;
    const src = p.source!;
    expect(p.clips).toHaveLength(1);
    expect(p.speed_ramps.length).toBeLessThanOrEqual(8);
    let end = 0;
    let used = (p.total_frames * 1000) / 30;
    for (const r of p.speed_ramps) {
      expect(r.start_frame).toBeGreaterThanOrEqual(end);
      expect(r.end_frame).toBeGreaterThan(r.start_frame);
      end = r.end_frame;
      for (const s of [r.speed_from, r.speed_to]) {
        expect(s).toBeGreaterThanOrEqual(Math.max(v.speed?.min ?? 0.25, v.fps < 50 ? 0.5 : Math.max(0.25, 30 / v.fps)) - 1e-9);
        expect(s).toBeLessThanOrEqual(v.speed?.max ?? 4);
      }
      used += ((r.speed_from + r.speed_to) / 2 - 1) * ((r.end_frame - r.start_frame) * 1000) / 30;
    }
    if (v.speed?.allow === false) expect(p.speed_ramps).toEqual([]);
    expect(Math.abs(src.source_used_ms - used)).toBeLessThanOrEqual(1);
    expect(src.src_end_ms - src.src_start_ms).toBe(src.source_used_ms);
    expect(src.src_start_ms).toBeGreaterThanOrEqual(0);
    expect(src.src_end_ms).toBeLessThanOrEqual(v.duration_ms);
  }
}
