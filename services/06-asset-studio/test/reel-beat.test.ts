// Pure tests (no ffmpeg): timeline arithmetic, filter graph text, hit and ramp expressions, ffprobe reading, plan intake.
import { plan, type BeatGrid, type Plan } from '@frys/reel-plan';
import { checkBeatOutput, mediaInfoFromProbe, probeArgs } from '../src/reel-args';
import { flashExpr, limitHits, pulseExpr, tauFrames } from '../src/reel-hits';
import { type BeatVideo, buildSteps, checkRamps, outputTimeAt, rampVideoArgs, setptsExpr, sourceAt, sourceUsed, videoFromPlan } from '../src/reel-ramp';
import { type BeatSlideshow, beatGraph, beatSlideshowArgs, beatTimeline, checkBeatSlideshow, clipHits, clipMotion, slideshowFromPlan } from '../src/reel-timeline';

const still = { type: 'still' as const };
const show = (starts: number[], fades: number[], total: number, hits: BeatSlideshow['hits'] = []): BeatSlideshow => ({
  total_frames: total,
  clips: starts.map((s, i) => ({ variant_id: `v${i % 12}`, start_frame: s, end_frame: starts[i + 1] ?? total, fade_frames: fades[i] ?? 0, motion: still })),
  hits,
});

describe('timeline arithmetic (design 4.2)', () => {
  it('L_i, pre/post and xfade offsets for a mixed show', () => {
    const s = show([0, 45, 100, 160, 230], [0, 0, 10, 0, 7], 300);
    const tl = beatTimeline(s);
    expect(tl.pre).toEqual([0, 0, 5, 0, 4]);
    expect(tl.post).toEqual([0, 0, 5, 0, 3]);
    expect(tl.offsets).toEqual([0, 45, 95, 160, 226]);
    expect(tl.lengths).toEqual([45, 55 + 5, 60 + 5 + 0, 70 + 0 + 3, 70 + 4]);
    expect(tl.lengths.reduce((a, b) => a + b, 0) - 10 - 7).toBe(300);
  });

  it('sum(L) - sum(fades) = total for many shapes (property)', () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 200; round++) {
      const n = 2 + rnd(10);
      const starts = [0];
      for (let i = 1; i < n; i++) starts.push(starts[i - 1] + 20 + rnd(60));
      const total = starts[n - 1] + 20 + rnd(60);
      const fades = starts.map((_, i) => (i === 0 ? 0 : rnd(3) === 0 ? 0 : 1 + rnd(14)));
      const s = show(starts, fades, total);
      if (checkBeatSlideshow(s)) continue; // some random fades overlap; those are refused, which is also checked below
      const tl = beatTimeline(s);
      expect(tl.lengths.reduce((a, b) => a + b, 0) - fades.reduce((a, b) => a + b, 0)).toBe(total);
      // join k: the stream so far ends exactly one fade after the join's offset
      for (let k = 1; k < n; k++) expect(tl.cuts[k] + tl.post[k]).toBe(tl.offsets[k] + fades[k]);
    }
  });

  it('refuses shapes that would break the arithmetic', () => {
    const base = (over: Partial<BeatSlideshow>) => checkBeatSlideshow({ ...show([0, 60, 120], [0, 0, 0], 180), ...over });
    expect(base({})).toBeNull();
    expect(base({ total_frames: 60 })).toMatch(/3 to 90/);
    expect(checkBeatSlideshow(show([0, 60, 120], [0, 0, 0], 181))).toBeNull(); // length need not be a round number
    expect(checkBeatSlideshow(show([0, 60, 120], [4, 0, 0], 180))).toMatch(/bad fade/); // first clip has no fade
    expect(checkBeatSlideshow(show([0, 60, 120], [0, 130, 0], 180))).toMatch(/before frame 0/);
    expect(checkBeatSlideshow(show([0, 60, 70, 120], [0, 20, 20, 0], 180))).toMatch(/runs into the next fade/);
    expect(checkBeatSlideshow({ ...show([0, 60, 120], [0, 0, 0], 180), hits: [{ frame: 180, type: 'flash', strength: 0.2 }] })).toMatch(/outside/);
    const gap = show([0, 60, 120], [0, 0, 0], 180);
    gap.clips[1].start_frame = 61;
    expect(checkBeatSlideshow(gap)).toMatch(/must start at frame 60/);
  });

  it('graph: hard-cut runs are concatenated, fades use xfade with the exact offsets', () => {
    const g = beatGraph(show([0, 45, 100, 160, 230], [0, 0, 10, 0, 7], 300));
    expect(g).toContain('[v0][v1]concat=n=2:v=1:a=0[r0]');
    expect(g).toContain('[v2][v3]concat=n=2:v=1:a=0[r1]');
    expect(g).toContain('[v4]concat=n=1:v=1:a=0[r2]');
    expect(g).toContain('[r0][r1]xfade=transition=fade:duration=0.333333:offset=3.166667[x1]');
    expect(g).toContain('[x1][r2]xfade=transition=fade:duration=0.233333:offset=7.533333[xout]');
    expect(g.endsWith('[xout]format=yuv420p[vout]')).toBe(true);
  });

  it('graph: no fades means one concat, no xfade', () => {
    const g = beatGraph(show([0, 50, 100], [0, 0, 0], 150));
    expect(g).toContain('[v0][v1][v2]concat=n=3:v=1:a=0[xout]');
    expect(g).not.toContain('xfade');
  });

  it('args: silent track as long as the picture, output length set', () => {
    const a = beatSlideshowArgs(show([0, 50, 100], [0, 0, 0], 150), ['a.jpg', 'b.jpg', 'c.jpg'], 'out.mp4');
    expect(a.slice(a.indexOf('-t') - 2, a.indexOf('-t') + 4)).toEqual(['-f', 'lavfi', '-t', '5', '-i', 'anullsrc=r=48000:cl=stereo']);
    expect(a.slice(-3)).toEqual(['-t', '5', 'out.mp4']);
    expect(a).toContain('3:a');
  });

  it('prescale option reaches the filter graph', () => {
    expect(beatGraph(show([0, 50, 100], [0, 0, 0], 150), { prescale: 4 })).toContain('scale=4320:7680');
    expect(beatGraph(show([0, 50, 100], [0, 0, 0], 150))).toContain('scale=2160:3840');
  });
});

describe('motion and hits (design 4.3)', () => {
  it('zoom keeps the anchor under the same spot; pan is clamped to the photo', () => {
    const z = clipMotion({ type: 'zoom_in', from: 1, to: 1.08, anchor: { x: 0.4, y: 0.3 } }, 91, '');
    expect(z).toEqual({ z: '1+0.08*on/90', x: '0.4*(iw-iw/zoom)', y: '0.3*(ih-ih/zoom)' });
    const p = clipMotion({ type: 'pan', scale: 1.05, from: { x: 0.5, y: 0.5 }, to: { x: 0.3, y: 0.4 } }, 61, '');
    expect(p.z).toBe('1.05');
    expect(p.x).toBe('max(0,min(iw-iw/zoom,(0.5+-0.2*on/60)*iw-iw/zoom/2))');
  });

  it('frames: linear and eased zoom and window text', () => {
    const f = (ease: 'linear' | 'in_out') => clipMotion({ type: 'frames', from: { cx: 0.5, cy: 0.5, zoom: 1 }, to: { cx: 0.4, cy: 0.5, zoom: 1.2 }, ease }, 31, '');
    expect(f('linear').z).toBe('1+0.2*(on/30)');
    expect(f('in_out').z).toBe('1+0.2*(on/30)*(on/30)*(3-2*(on/30))');
    expect(f('linear').x).toContain('max(0,min(iw-iw/zoom,');
  });

  it('pulse is added to the zoom, starts on the hit frame and is 0 before it', () => {
    const e = pulseExpr([{ frame: 12, type: 'zoom_pulse', strength: 0.5 }], 'on', 4);
    expect(e).toBe('0.02*gte(on,12)*exp(-max(0,on-12)/4)');
    expect(clipMotion(still, 30, e).z).toBe(`1+${e}`);
    expect(pulseExpr([{ frame: 12, type: 'flash', strength: 0.2 }], 'on', 4)).toBe('');
  });

  it('flash is capped at 0.25 brightness', () => {
    expect(flashExpr([{ frame: 5, type: 'flash', strength: 0.9 }])).toBe('0.25*gte(n,5)*exp(-max(0,n-5)/4)');
    expect(flashExpr([])).toBeNull();
  });

  it('tau is a quarter beat, at least 2 frames; at most 3 hits per clip', () => {
    expect([tauFrames(15), tauFrames(30), tauFrames(4)]).toEqual([4, 8, 2]);
    const hits = [9, 3, 7, 1, 5].map((frame) => ({ frame, type: 'zoom_pulse' as const, strength: 0.5 }));
    expect(limitHits(hits)).toEqual({ kept: [1, 3, 5].map((frame) => ({ frame, type: 'zoom_pulse', strength: 0.5 })), dropped: 2 });
  });

  it('hits are moved into the clip\'s own frame numbers (the clip starts pre frames before its cut)', () => {
    const s = show([0, 60, 120], [0, 10, 0], 180, [{ frame: 60, type: 'zoom_pulse', strength: 1 }, { frame: 10, type: 'flash', strength: 0.2 }, { frame: 59, type: 'zoom_pulse', strength: 1 }]);
    const tl = beatTimeline(s);
    expect(clipHits(s, tl, 1).hits.map((h) => h.frame)).toEqual([5]); // hit on the cut belongs to the incoming clip: 60 - offset 55
    expect(clipHits(s, tl, 0).hits.map((h) => h.frame)).toEqual([10, 59]);
  });
});

describe('speed ramps (design 4.4)', () => {
  const r = (a: number, b: number, from: number, to: number, easing: 'linear' | 'smooth' = 'smooth') => ({ start_frame: a, end_frame: b, speed_from: from, speed_to: to, easing });

  it('no ramps is one 1x step', () => {
    const steps = buildSteps([], 90);
    expect(steps).toHaveLength(1);
    expect(sourceUsed(steps)).toBeCloseTo(3, 9);
    expect(setptsExpr(steps)).toBe('((T-STARTT)*1-0.0005)/TB');
  });

  it('is continuous and matches the exact source time at the ends of a smooth ramp', () => {
    const steps = buildSteps([r(30, 60, 1, 0.5), r(60, 90, 0.5, 0.5, 'linear'), r(90, 105, 0.5, 1)], 150);
    for (let i = 1; i < steps.length; i++) expect(steps[i].src_start).toBeCloseTo(steps[i - 1].src_end, 9);
    // 1x for 1 s, then a smooth ramp 1 -> 0.5 over 1 s uses the mean speed 0.75 s of source (smoothstep is symmetric)
    expect(sourceAt(steps, 30)).toBeCloseTo(1, 9);
    expect(sourceAt(steps, 60)).toBeCloseTo(1.75, 6);
    expect(sourceAt(steps, 90)).toBeCloseTo(2.25, 6);
    expect(sourceAt(steps, 105)).toBeCloseTo(2.25 + 0.375, 3); // midpoint steps: exact for a linear ramp, within 0.1 ms for smoothstep
    expect(sourceUsed(steps)).toBeCloseTo(2.25 + 0.375 + 45 / 30, 3);
  });

  it('output time is the inverse of source time', () => {
    const steps = buildSteps([r(30, 60, 1, 2), r(60, 75, 0.35, 0.35, 'linear')], 120);
    for (const f of [0, 10, 30, 45, 59, 60, 70, 90, 119]) expect(outputTimeAt(steps, sourceAt(steps, f))).toBeCloseTo(f / 30, 6);
  });

  it('a ramp has at most 12 steps, and 8 ramps give a short expression', () => {
    const ramps = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => r(k * 300, k * 300 + 240, 1, 0.5));
    const steps = buildSteps(ramps, 2400);
    expect(steps.length).toBeLessThanOrEqual(8 * 12 + 9);
    expect(setptsExpr(steps).length).toBeLessThan(8192);
  });

  it('checks: order, overlap, speed limits, count, source length', () => {
    const v = (ramps: BeatVideo['ramps'], over: Partial<BeatVideo> = {}): BeatVideo => ({ src_start_ms: 0, crop: { x: 0, y: 0, w: 1080, h: 1920 }, total_frames: 150, ramps, hits: [], ...over });
    expect(checkRamps(v([r(30, 60, 1, 0.5)]))).toBeNull();
    expect(checkRamps(v([r(30, 60, 1, 0.5), r(50, 70, 1, 1)]))).toMatch(/overlap/);
    expect(checkRamps(v([r(30, 60, 1, 0.2)]))).toMatch(/0.25 to 4/);
    expect(checkRamps(v([r(30, 60, 1, 5)]))).toMatch(/0.25 to 4/);
    expect(checkRamps(v([r(30, 200, 1, 1)]))).toMatch(/inside the Reel/);
    expect(checkRamps(v(Array.from({ length: 9 }, (_, k) => r(k * 10, k * 10 + 5, 1, 1))))).toMatch(/at most 8/);
    expect(checkRamps(v([]), 4000)).toMatch(/needs? 5000 ms|need 5000 ms/); // 5 s of source needed, 4 s present
    expect(checkRamps(v([r(0, 150, 0.5, 0.5, 'linear')]), 4000)).toBeNull(); // slow-mo uses 2.5 s
  });

  it('args: setpts, fps round=up, silent audio, source read with a margin', () => {
    const a = rampVideoArgs({ src_start_ms: 4200, crop: { x: 0, y: 0, w: 1080, h: 1920 }, total_frames: 90, ramps: [r(30, 60, 1, 0.5)], hits: [{ frame: 60, type: 'zoom_pulse', strength: 1 }] }, 'in.mp4', 'out.mp4');
    const vf = a[a.indexOf('-vf') + 1];
    expect(vf).toMatch(/^setpts='\(.*\)\/TB',fps=30:round=up:start_time=0,crop=1080:1920:0:0,scale=1080:1920:flags=lanczos,setsar=1,scale=w='trunc\(1080\*\(1\+0\.04\*gte\(n,60\)/);
    expect(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 2)).toEqual(['-ss', '4.2']);
    expect(a).toContain('1:a:0');
    expect(a).toContain('cfr');
    expect(a.slice(-3)).toEqual(['-t', '3', 'out.mp4']);
  });
});

// ---- plan intake with the real engine ----

const grid = (): BeatGrid => {
  const beats = Array.from({ length: 160 }, (_, i) => 250 + i * 500);
  return {
    audio_id: '1', bpm: 120, beats_per_bar: 4, beats_ms: beats, strength: beats.map((_, i) => (i % 4 === 0 ? 80 : 40)), downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0),
    first_stable_beat_idx: 0, analyzed_to_ms: 80_000, sections: [{ start_ms: 0, end_ms: 80_000, energy: 'mid', change_strength: 0 }],
    drops: [{ t_ms: 10_250, beat_idx: 20, kind: 'drop', strength: 85 }], confidence: { overall: 0.9, label: 'good', half_double_risk: false },
  };
};

describe('plan intake', () => {
  const slides = (style: 'calm' | 'punchy' | 'hype'): Plan => plan({ schema: 'reel-plan-request/1', kind: 'slideshow', grid: grid(), style, photos: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }, { id: 'f' }], length: { target_ms: 20_000 } });

  it.each(['calm', 'punchy', 'hype'] as const)('a %s plan from the real engine is accepted and its frames add up', (style) => {
    const p = slides(style);
    const r = slideshowFromPlan(p);
    if (!r.ok) throw new Error(r.message);
    const tl = beatTimeline(r.value);
    const fades = r.value.clips.reduce((a, c) => a + c.fade_frames, 0);
    expect(tl.lengths.reduce((a, b) => a + b, 0) - fades).toBe(p.total_frames);
    expect(beatGraph(r.value)).toContain('[vout]');
  });

  it('refuses a plan with errors, a video plan, or a broken clip list', () => {
    const p = slides('punchy');
    expect(slideshowFromPlan({ ...p, errors: [{ code: 'x', message: 'x', clip_index: null }] }).ok).toBe(false);
    expect(slideshowFromPlan({ ...p, kind: 'video' }).ok).toBe(false);
    const broken = { ...p, clips: p.clips.map((c, i) => (i === 1 ? { ...c, start_frame: c.start_frame + 1 } : c)) };
    expect(slideshowFromPlan(broken).ok).toBe(false);
  });

  it('a video plan becomes ramps with the same frames', () => {
    const p = plan({ schema: 'reel-plan-request/1', kind: 'video', grid: grid(), style: 'punchy', length: { target_ms: 20_000 }, video: { duration_ms: 40_000, fps: 60 } });
    expect(p.errors).toEqual([]);
    const r = videoFromPlan(p, { x: 0, y: 0, w: 1080, h: 1920 }, 40_000);
    if (!r.ok) throw new Error(r.message);
    expect(r.value.ramps.map((x) => [x.start_frame, x.end_frame])).toEqual(p.speed_ramps.map((x) => [x.start_frame, x.end_frame]));
    // The render's source use matches the planner's own figure to one output frame.
    const used = sourceUsed(buildSteps(r.value.ramps, r.value.total_frames)) * 1000;
    expect(Math.abs(used - (p.source?.source_used_ms ?? 0))).toBeLessThanOrEqual(1000 / 30 + 1);
    expect(videoFromPlan(p, { x: 0, y: 0, w: 1080, h: 1920 }, 5000).ok).toBe(false); // clip too short for the ramps
  });
});

describe('ffprobe reading', () => {
  const good = {
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, pix_fmt: 'yuv420p', avg_frame_rate: '30/1', r_frame_rate: '30/1', nb_read_frames: '150' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' },
    ],
    format: { duration: '5.000000' },
  };
  const head = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('moov'), Buffer.from([0, 0, 0, 8]), Buffer.from('mdat')]);

  it('reads the target spec and counts frames', () => {
    const info = mediaInfoFromProbe(good);
    expect(info).toMatchObject({ width: 1080, height: 1920, fps: 30, video: 'h264', pixFmt: 'yuv420p', audio: 'aac', sampleRate: 48000, durationMs: 5000, frames: 150 });
    expect(checkBeatOutput(info, 150, 1000, head)).toEqual([]);
  });

  it('reports a wrong frame count and a bad file in plain words', () => {
    expect(checkBeatOutput(mediaInfoFromProbe(good), 151, 1000, head)).toEqual(expect.arrayContaining(['picture has 150 frames, expected 151']));
    const bad = mediaInfoFromProbe({ streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, pix_fmt: 'yuv420p10le', avg_frame_rate: '60000/1001' }], format: {} });
    const out = checkBeatOutput(bad, 150, 1000, head);
    expect(out.length).toBeGreaterThanOrEqual(5);
    expect(mediaInfoFromProbe(null).video).toBeNull();
  });

  it('turns a rotated video upright', () => {
    const info = mediaInfoFromProbe({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }], format: {} });
    expect([info.width, info.height]).toEqual([1080, 1920]);
  });

  it('probe args ask for exact frame counts as JSON', () => {
    expect(probeArgs('a.mp4')).toEqual(['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-print_format', 'json', 'a.mp4']);
  });
});
