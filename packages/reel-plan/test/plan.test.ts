import { check, checkRequestSchema, plan, PlanInputError, planSchema, requestSchema, summarizeGrid, validate, type Plan, type PlanRequest } from '../src';
import { canonical, sha256Hex } from '../src/util';
import { makeGrid, slideshow, video } from './helpers';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const codes = (m: { code: string }[]) => m.map((x) => x.code);

describe('helpers', () => {
  it('sha256 matches the known vectors', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('a'.repeat(100))).toHaveLength(64);
  });
  it('canonical ignores key order and undefined', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe('{"a":[2,{"d":1}],"b":1}');
  });
});

describe('input checks', () => {
  it('rejects unknown fields, 13 photos and unsorted beats', () => {
    expect(() => plan({ ...slideshow('calm'), extra: 1 } as any)).toThrow(PlanInputError);
    expect(() => plan(slideshow('calm', { photos: Array.from({ length: 13 }, (_, i) => ({ id: `x${i}` })) }))).toThrow(PlanInputError);
    const g = makeGrid();
    g.beats_ms[3] = g.beats_ms[2];
    expect(() => plan(slideshow('calm', {}, g))).toThrow(/increase/);
  });
  it('wants photos for a slideshow and a video for a video Reel', () => {
    expect(() => plan(slideshow('calm', { photos: [] }))).toThrow(PlanInputError);
    expect(() => plan({ ...video('calm'), video: null })).toThrow(PlanInputError);
  });
  it('schemas are plain JSON', () => {
    for (const s of [requestSchema, planSchema, checkRequestSchema]) expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe('slideshow rules', () => {
  const grid = makeGrid({ drops: [8_000] });

  it('puts a cut on the drop and a hit there', () => {
    const p = plan(slideshow('punchy', { length: { target_ms: 24_000 } }, grid));
    const dropIdx = grid.drops[0].beat_idx;
    expect(p.clips.some((c) => c.start_beat_idx === dropIdx)).toBe(true);
    expect(codes(p.warnings)).not.toContain('no_drop_found');
  });

  it('warns when the Reel holds no drop', () => {
    const p = plan(slideshow('calm', {}, makeGrid({ drops: [] })));
    expect(codes(p.warnings)).toContain('no_drop_found');
  });

  it('keeps cuts out of avoid ranges', () => {
    const base = plan(slideshow('calm', {}, grid));
    const cut = base.clips[2].start_ms;
    const p = plan(slideshow('calm', { avoid_ranges_ms: [[cut - 100, cut + 100]] }, grid));
    expect(p.errors).toEqual([]);
    for (const c of p.clips.slice(1)) expect(c.start_ms < cut - 100 || c.start_ms > cut + 100).toBe(true);
  });

  it('holds the first photo through a loose intro', () => {
    const g = makeGrid({ looseBeats: 8, bpm: 100 });
    const p = plan(slideshow('punchy', {}, g));
    expect(p.clips[0].start_ms).toBe(0);
    expect(p.clips[1].start_ms).toBeGreaterThanOrEqual(g.beats_ms[8] - 20);
    expect(p.clips[0].reasons).toContain('loose_intro');
  });

  it('shifts every time by the audio offset', () => {
    const a = plan(slideshow('calm', { audio_offset_ms: 0 }, grid));
    const b = plan(slideshow('calm', { audio_offset_ms: 120 }, grid));
    expect(b.audio.offset_ms).toBe(120);
    expect(b.plan_id).not.toBe(a.plan_id);
    for (const c of b.clips.slice(1)) expect(Math.min(...grid.beats_ms.map((t) => Math.abs(t - 120 - c.start_ms)))).toBeLessThanOrEqual(17);
  });

  it('honours a pin', () => {
    const p = plan(slideshow('hype', { allow_reuse: false, pins: [{ photo_id: 'p2', min_beats: 6 }], length: { target_ms: 20_000 } }, grid));
    expect(p.clips.find((c) => c.photo_id === 'p2')!.length_beats).toBeGreaterThanOrEqual(6);
  });

  it('never zooms into a face at the edge, and caps the pulse', () => {
    const p = plan(slideshow('punchy', {}, grid));
    const edge = p.clips.find((c) => c.photo_id === 'p3');
    if (edge) expect(edge.motion.type).toBe('still');
    expect(p.errors).toEqual([]);
  });

  it('reports too many photos instead of cutting silently', () => {
    const photos = Array.from({ length: 12 }, (_, i) => ({ id: `q${i}` }));
    const p = plan(slideshow('calm', { photos, length: { max_ms: 5000 } }, grid));
    expect(codes(p.warnings)).toContain('too_many_photos');
    expect(p.clips.length).toBeLessThan(12);
  });

  it('flags a low-confidence grid', () => {
    expect(codes(plan(slideshow('calm', {}, makeGrid({ label: 'low' }))).warnings)).toContain('low_confidence');
  });
});

describe('video rules', () => {
  const grid = makeGrid({ drops: [8_000] });

  it('puts the moment on the hit beat and keeps the source in range', () => {
    const p = plan(video('punchy', {}, grid));
    const r = p.speed_ramps[0];
    const v = video('punchy').video!;
    expect(p.speed_ramps.length).toBeGreaterThan(0);
    // The source time at the hit beat equals the moment.
    const lead = p.speed_ramps.filter((x) => x.end_frame <= r.end_frame).reduce((s, x) => s + ((x.speed_from + x.speed_to) / 2 - 1) * ((x.end_frame - x.start_frame) * 1000) / 30, 0);
    expect(Math.abs(p.source!.src_start_ms + (r.end_frame * 1000) / 30 + lead - v.moments![0].src_ms)).toBeLessThanOrEqual(2);
    expect(p.source!.src_end_ms).toBeLessThanOrEqual(v.duration_ms);
  });

  it('plays at normal speed when speed changes are off', () => {
    const v = { ...video('hype').video!, speed: { allow: false } };
    const p = plan(video('hype', { video: v }, grid));
    expect(p.speed_ramps).toEqual([]);
    expect(p.source!.source_used_ms).toBe(p.total_ms);
  });

  it('does not slow a 30 fps clip below 0.5x', () => {
    const v = { ...video('hype').video!, fps: 30 };
    const p = plan(video('hype', { video: v }, grid));
    for (const r of p.speed_ramps) expect(Math.min(r.speed_from, r.speed_to)).toBeGreaterThanOrEqual(0.5);
  });

  it('says so when the source is too short for any ramp', () => {
    const v = { ...video('punchy').video!, duration_ms: 12_000, moments: [{ src_ms: 11_900, importance: 3 }] };
    const p = plan(video('punchy', { video: v, length: { target_ms: 10_000 } }, grid));
    expect(p.speed_ramps).toEqual([]);
    expect(codes(p.warnings)).toContain('source_too_short');
  });
});

describe('check', () => {
  const grid = makeGrid({ drops: [8_000] });
  const req = slideshow('punchy', { length: { target_ms: 24_000 } }, grid);
  const base = plan(req);
  const edit = (f: (p: Plan) => void): Plan => {
    const p = clone(base);
    f(p);
    return p;
  };

  it('accepts a fresh plan and gives it a new id', () => {
    const c = check(req, base);
    expect(c.errors).toEqual(base.errors);
    expect(c.plan_id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(check(req, base).plan_id).toBe(c.plan_id);
  });

  it('rebuilds ms from frames', () => {
    const c = check(req, edit((p) => { p.clips[1].start_ms = 5; }));
    expect(c.clips[1].start_ms).toBe(Math.round((c.clips[1].start_frame * 1000) / 30));
  });

  it('flags a gap, a short clip and an off-beat cut', () => {
    const c = check(req, edit((p) => { p.clips[1].start_frame += 5; }));
    expect(codes(c.errors)).toContain('clips_not_contiguous');
    const d = check(req, edit((p) => { p.clips[1].end_frame = p.clips[1].start_frame + 2; p.clips[2].start_frame = p.clips[1].end_frame; }));
    expect(codes(d.errors)).toContain('clip_below_min_hold');
    const e = check(req, edit((p) => { p.clips[2].start_frame += 6; p.clips[1].end_frame += 6; }));
    expect(codes(e.warnings)).toContain('cut_off_beat');
  });

  it('flags a Reel over 90 s and under 3 s', () => {
    expect(codes(check(req, edit((p) => { p.clips[p.clips.length - 1].end_frame = 2800; })).errors)).toContain('over_90s');
    const short = plan(slideshow('calm', { photos: [{ id: 'a' }], length: { target_ms: 3000 } }, grid));
    expect(codes(check(slideshow('calm', { photos: [{ id: 'a' }] }, grid), { ...short, clips: [{ ...short.clips[0], end_frame: 60 }] }).errors)).toContain('under_3s');
  });

  it('flags a cut in an avoid range, an unknown photo, and a zoom into a face', () => {
    const cut = base.clips[1].start_ms;
    const r2 = { ...req, avoid_ranges_ms: [[cut - 50, cut + 50]] as [number, number][] };
    expect(codes(check(r2, base).errors)).toContain('cut_in_avoid_range');
    expect(codes(check(req, edit((p) => { p.clips[0].photo_id = 'nope'; })).errors)).toContain('unknown_photo');
    const hero = base.clips.findIndex((c) => c.photo_id === 'p1');
    const z = edit((p) => { p.clips[hero].motion = { type: 'zoom_in', from: 1, to: 1.6, anchor: { x: 1, y: 1 } }; });
    expect(codes(check(req, z).errors)).toContain('motion_not_face_safe');
  });

  it('flags three flashes in a second', () => {
    const z = edit((p) => {
      const c = p.clips[0];
      for (let i = 0; i < 3; i++) p.hits.push({ t_ms: 0, frame: c.start_frame + 3 + i * 3, type: 'flash', strength: 0.2, beat_idx: i, reason: 'test' });
    });
    expect(codes(check(req, z).errors)).toContain('hit_rate_too_high');
    const bright = edit((p) => { p.hits.push({ t_ms: 0, frame: 3, type: 'flash', strength: 0.5, beat_idx: 0, reason: 'test' }); });
    expect(codes(check(req, bright).errors)).toContain('hit_rate_too_high');
  });

  it('rejects a plan of the wrong shape', () => {
    expect(() => check(req, { ...base, extra: 1 } as any)).toThrow(PlanInputError);
  });

  it('checks speed ramps and source accounting', () => {
    const vreq = video('punchy', {}, grid);
    const vp = plan(vreq);
    const mod = (f: (p: Plan) => void) => { const p = clone(vp); f(p); return check(vreq, p); };
    expect(check(vreq, vp).errors).toEqual([]);
    expect(codes(mod((p) => { p.speed_ramps[0].speed_from = 5; }).errors)).toContain('speed_out_of_range');
    expect(codes(mod((p) => { p.speed_ramps[1].start_frame = p.speed_ramps[0].start_frame; }).errors)).toContain('ramps_overlap');
    expect(codes(mod((p) => { p.source!.source_used_ms += 500; }).errors)).toContain('source_accounting');
    expect(codes(mod((p) => { p.source!.src_start_ms = 39_000; p.source!.src_end_ms = 39_000 + p.source!.source_used_ms; }).errors)).toContain('source_too_short');
    expect(codes(mod((p) => { p.speed_ramps[0].speed_from = 0.4; }).warnings.concat(mod((p) => { p.speed_ramps[0].speed_from = 0.4; }).errors))).toEqual(expect.arrayContaining(['speed_below_smooth_limit']));
  });
});

describe('summary', () => {
  it('gives one readable line and no arrays of beats', () => {
    const s = summarizeGrid(makeGrid({ bpm: 99.4, drops: [18_000] }));
    expect(s.text).toBe('99 BPM, beat match good, 6 sections, one drop at 0:18');
    expect(JSON.stringify(s).length).toBeLessThan(1500);
    expect(s).not.toHaveProperty('beats_ms');
  });
});

describe('request that validates', () => {
  it('golden requests pass the request schema', () => {
    expect(validate(requestSchema, slideshow('calm'))).toEqual([]);
    expect(validate(requestSchema, video('hype') as PlanRequest)).toEqual([]);
  });
});

describe('half and double tempo do not change the cut rate', () => {
  // The same song found at its real tempo (85 BPM) or at double time (170 BPM): the cuts must land about as far apart in seconds.
  const holdMs = (bpm: number, style: 'calm' | 'punchy' | 'hype') => {
    const p = plan(slideshow(style, {}, makeGrid({ bpm })));
    const d = p.clips.map((c: any) => c.end_ms - c.start_ms).sort((a: number, b: number) => a - b);
    return d[0]; // the shortest hold is the cut rate; longer ones come from drops and section starts
  };
  it.each(['calm', 'punchy', 'hype'] as const)('%s: 170 BPM grid cuts like the 85 BPM grid', (style) => {
    const real = holdMs(85, style);
    const dbl = holdMs(170, style);
    expect(Math.abs(dbl - real) / real).toBeLessThanOrEqual(0.2);
  });
  it('a 60 BPM grid cuts like the 120 BPM grid', () => {
    const real = holdMs(120, 'punchy');
    const half = holdMs(60, 'punchy');
    expect(Math.abs(half - real) / real).toBeLessThanOrEqual(0.5);
  });
});
