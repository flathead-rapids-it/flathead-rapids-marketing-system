import type { BeatGridData, FullPlan } from '../lib/api';
import { evenClips } from '../lib/reels';
import {
  beatIndexAt, beatSlideshowProblems, beatTimesReel, beatsCrossed, followScroll, frameToMs, laneRamps, msToFrame, planMessages, planMotion, slideshowBeatBody, sourceText, speedAt,
  videoPlanRequest, moodStyleFor, pacingFor, pacedClips,
} from '../lib/beat-plan';
// The real plan engine and the real render check: a plan built here must pass them.
// They are loaded with require so the portal type check does not have to compile the server (it has its own build).
/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { check, plan: makePlan } = require('../../../packages/reel-plan/src/index') as { check: (r: any, p: any) => any; plan: (r: any) => any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { checkBeatRequest } = require('../../../services/06-asset-studio/src/reel-beat-request') as { checkBeatRequest: (b: any) => any };

// 120 BPM for 40 s: a beat every 500 ms, a bar every 4 beats.
const beats = Array.from({ length: 80 }, (_, i) => i * 500);
const grid = {
  schema: 'beat-grid/1', status: 'ready', audio_id: '77', analyzer_version: 1, analyzed_to_ms: 40_000, bpm: 120, beats_per_bar: 4, first_stable_beat_idx: 0,
  beats_ms: beats, strength: beats.map(() => 50), downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), sections: [], drops: [],
  confidence: { overall: 0.9, label: 'good', half_double_risk: false }, wave: { hop_ms: 20, peak_b64: 'AA==', low_b64: 'AA==' },
} as unknown as BeatGridData;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = [1, 2, 3, 4].map(uuid);

describe('frames', () => {
  it('round trips at 30 fps', () => {
    expect(msToFrame(500)).toBe(15);
    expect(frameToMs(15)).toBe(500);
    expect(frameToMs(msToFrame(2000))).toBe(2000);
  });
});

describe('photo plan from edited clips', () => {
  const clips = evenClips(ids, 4, 0); // 2 s each, 8 s
  const body = slideshowBeatBody(grid, clips, 'calm', { unit: '4', custom: 3 }, 0, 500, 'zoom_in');

  it('puts the cuts on the clip beats with contiguous frames', () => {
    const p = body.plan as { total_ms: number; clips: { start_frame: number; end_frame: number; transition_in: unknown }[] };
    expect(p.clips.map((c) => c.start_frame)).toEqual([0, 60, 120, 180]);
    expect(p.clips[3].end_frame).toBe(240);
    expect(p.total_ms).toBe(8000);
    expect(p.clips[0].transition_in).toEqual({ type: 'cut', ms: 0 });
    expect(p.clips[1].transition_in).toEqual({ type: 'fade', ms: 500 });
  });
  it('leaves the wave out of the request and lists each photo once', () => {
    const r = body.request as { grid: object; photos: unknown[]; snap: { unit: string } };
    expect(r.grid).not.toHaveProperty('wave');
    expect(r.photos).toHaveLength(4);
    expect(r.snap.unit).toBe('4_beats');
  });
  it('shifts the cuts by the audio offset', () => {
    const b = slideshowBeatBody(grid, evenClips(ids, 4, 2), 'calm', { unit: '4', custom: 3 }, 500, 0, 'still');
    expect((b.plan as { clips: object[] }).clips[1]).toMatchObject({ start_ms: 2500, start_beat_idx: 6 });
  });
  it('passes the real plan check with no errors, for every motion and with and without fades', () => {
    for (const motion of ['still', 'zoom_in', 'zoom_out', 'pan'] as const) {
      for (const fade of [0, 500]) {
        const b = slideshowBeatBody(grid, clips, 'calm', { unit: '4', custom: 3 }, 0, fade, motion);
        const out = check(b.request, b.plan);
        expect(out.errors).toEqual([]);
        expect(out.total_ms).toBe(8000);
      }
    }
  });
  it('is accepted by the render API check (the server side of POST /reels)', () => {
    const b = slideshowBeatBody(grid, clips, 'calm', { unit: '4', custom: 3 }, 0, 500, 'zoom_in');
    const checked = check(b.request, b.plan);
    const r = checkBeatRequest({ kind: 'slideshow', beat: { request: b.request, plan: checked } });
    expect(r.ok).toBe(true);
    if (r.ok && r.value.kind === 'slideshow') expect(r.value.spec.photos.map((x: { variant_id: string }) => x.variant_id)).toEqual(ids);
  });
  it('reports a Reel under 3 s as an error', () => {
    const short = slideshowBeatBody(grid, evenClips(ids.slice(0, 2), 2, 0), 'calm', { unit: '1', custom: 3 }, 0, 0, 'still');
    expect(check(short.request, short.plan).errors.map((e: { code: string }) => e.code)).toContain('under_3s');
  });
});

describe('video plan', () => {
  const request = videoPlanRequest(grid, 20_000, 'punchy', { unit: 'bar', custom: 4 }, 0, 12_000);
  it('builds a request the engine accepts and plans', () => {
    expect(request.grid).not.toHaveProperty('wave');
    expect(request.video).toEqual({ duration_ms: 20_000, fps: 30 });
    const p = makePlan(request);
    expect(p.errors).toEqual([]);
    expect(p.kind).toBe('video');
    expect(p.clips).toHaveLength(1);
  });
  it('the engine plan is accepted by the render API check and has a speed lane', () => {
    const p = makePlan(request);
    const r = checkBeatRequest({ kind: 'video', spec: { asset_id: uuid(9), crop: { x: 0, y: 0, w: 608, h: 1080 } }, beat: { request, plan: check(request, p) } });
    expect(r.ok).toBe(true);
    const lane = laneRamps(p as unknown as FullPlan);
    expect(p.speed_ramps.length).toBeGreaterThan(0);
    expect(lane.length).toBe(p.speed_ramps.length);
    expect(sourceText(p as unknown as FullPlan)).toMatch(/^Uses \d+:\d\d to \d+:\d\d of the video\.$/);
  });
});

describe('speed lane', () => {
  const ramps = laneRamps({ speed_ramps: [{ id: 'r1', start_ms: 1000, end_ms: 2000, speed_from: 1, speed_to: 0.5, easing: 'smooth' }, { id: 'r2', start_ms: 2000, end_ms: 3000, speed_from: 0.5, speed_to: 0.5, easing: 'linear' }] });
  it('labels ramps in plain words', () => {
    expect(ramps.map((r) => r.text)).toEqual(['1x to 0.5x', '0.5x slow']);
  });
  it('gives the speed at a time', () => {
    expect(speedAt(ramps, 500)).toBe(1);
    expect(speedAt(ramps, 1500)).toBeCloseTo(0.75);
    expect(speedAt(ramps, 2500)).toBe(0.5);
    expect(speedAt(ramps, 3000)).toBe(1);
  });
  it('is empty with no ramps', () => {
    expect(laneRamps({ speed_ramps: [] })).toEqual([]);
    expect(sourceText({ source: null })).toBe('');
  });
});

describe('playhead and click track', () => {
  const t = beatTimesReel(beats, 100);
  it('moves beat times by the audio offset', () => {
    expect(t[0]).toBe(-100);
    expect(t[2]).toBe(900);
  });
  it('lists the beats passed in one step', () => {
    expect(beatsCrossed(890, 910, t)).toEqual([2]);
    expect(beatsCrossed(900, 920, t)).toEqual([]); // 900 was already passed
    expect(beatsCrossed(0, 200, t)).toEqual([]);
    expect(beatsCrossed(380, 420, t)).toEqual([1]);
  });
  it('treats a jump or a step back as a seek, not play', () => {
    expect(beatsCrossed(0, 5000, t)).toEqual([]);
    expect(beatsCrossed(2000, 1000, t)).toEqual([]);
  });
  it('finds the beat under the playhead', () => {
    expect(beatIndexAt(t, -200)).toBe(-1);
    expect(beatIndexAt(t, 400)).toBe(1);
    expect(beatIndexAt(t, 399)).toBe(0);
  });
  it('scrolls only when the playhead leaves the middle of the view', () => {
    expect(followScroll(100, 400, 300)).toBe(100);
    expect(followScroll(100, 400, 520)).toBe(440);
    expect(followScroll(100, 400, 120)).toBe(40);
    expect(followScroll(0, 400, 5000)).toBe(4920);
  });
});

describe('small helpers', () => {
  it('maps motions to plan motions', () => {
    expect(planMotion('still')).toEqual({ type: 'still' });
    expect(planMotion('zoom_out')).toMatchObject({ type: 'zoom_in', from: 1.08, to: 1 });
    expect(planMotion('pan').type).toBe('pan');
  });
  it('joins warnings and errors', () => {
    expect(planMessages({ errors: [{ code: 'a', message: 'bad', clip_index: null }], warnings: [{ code: 'b', message: 'hm', clip_index: 1 }] })).toEqual(['bad', 'hm']);
  });
  it('checks photo count and length for a beat Reel', () => {
    expect(beatSlideshowProblems(4, 8000)).toEqual([]);
    expect(beatSlideshowProblems(2, 8000)[0]).toMatch(/at least 3 photos/);
    expect(beatSlideshowProblems(4, 2000)[0]).toMatch(/at least 3 s/);
    expect(beatSlideshowProblems(4, 91_000)[0]).toMatch(/at most 90 s/);
  });
});

describe('mood style', () => {
  const withMood = (mood_features: unknown, o: Record<string, unknown> = {}) => ({ ...grid, bpm: 128, mood_features, ...o }) as unknown as BeatGridData;
  const busy = { energy_mean: 70, energy_p90: 85, low_band_share: 20, onset_density: 5.2 };

  it('a loud, busy, fast song is hype: hype style, every beat', () => {
    expect(moodStyleFor(withMood(busy))).toEqual({ mood: 'hype', style: 'hype', snap: '1' });
  });
  it('a slow quiet song is calm: calm style, 4 beats', () => {
    expect(moodStyleFor(withMood({ ...busy, energy_mean: 40, energy_p90: 50, onset_density: 1 }, { bpm: 100 }))).toEqual({ mood: 'calm', style: 'calm', snap: '4' });
  });
  it('a grid found at half or double time gets the same cut rate in seconds', () => {
    const quiet = { ...busy, energy_mean: 40, energy_p90: 50, onset_density: 1 };
    expect(moodStyleFor(withMood(quiet, { bpm: 200 }))?.snap).toBe('4'); // working 100: 4 working beats = 8 grid beats, capped at 4
    expect(moodStyleFor(withMood(busy, { bpm: 64 }))?.snap).toBe('1'); // working 128: 1 working beat = 0.5 grid beat, floor 1
    expect(moodStyleFor(withMood({ ...busy, onset_density: 2 }, { bpm: 64 }))?.snap).toBe('1');
    expect(moodStyleFor(withMood({ ...busy, onset_density: 2 }, { bpm: 256 }))?.snap).toBe('4'); // 2 working beats = 4 grid beats
  });
  it('finders that disagree give no mood style', () => {
    expect(moodStyleFor(withMood(busy, { second_finder: { name: 'x', bpm: 90, agree: false } }))).toBeNull();
    expect(moodStyleFor(withMood(busy, { second_finder: { name: 'x', bpm: 130, agree: true } }))?.mood).toBe('hype');
  });
  it('an upbeat song gets punchy, 2 beats', () => {
    expect(moodStyleFor(withMood({ ...busy, onset_density: 2 }))).toEqual({ mood: 'upbeat', style: 'punchy', snap: '2' });
  });
  it('gives nothing without mood numbers (analyzer version 1) or when the analysis is not trusted', () => {
    expect(moodStyleFor(withMood(undefined))).toBeNull();
    expect(moodStyleFor(withMood(busy, { confidence: { overall: 0.4, label: 'low', half_double_risk: false } }))).toBeNull();
    expect(moodStyleFor(withMood(busy, { confidence: { overall: 0.9, label: 'good', half_double_risk: true } }))).toBeNull();
  });
});

describe('mood style switch', () => {
  it('is ON by default (pacing only) and only passes the pace while on', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'components/ReelBuilder.tsx'), 'utf8') as string;
    expect(src).toContain('const [moodOn, setMoodOn] = useState(true);');
    expect(src).toContain('const appliedMood = moodOn ? moodStyle : null;');
  });
});

describe('pacing from the song', () => {
  const busyF = { energy_mean: 70, energy_p90: 85, low_band_share: 0.3, onset_density: 5.2 };
  const g = (over: object = {}) => ({ ...grid, bpm: 128, mood_features: busyF, ...over }) as unknown as BeatGridData;
  const grid128 = (extra: object = {}) => {
    const b = Array.from({ length: 120 }, (_, i) => Math.round(i * 468.75));
    return g({ beats_ms: b, strength: b.map(() => 50), downbeats: b.map((_, i) => i).filter((i) => i % 4 === 0), ...extra });
  };
  it('a hype song gets hype pace from the mood', () => {
    expect(pacingFor(grid128())).toMatchObject({ style: 'hype', source: 'mood', mood: 'hype' });
  });
  it('finders that disagree fall back to the tempo alone, never to nothing', () => {
    const p = pacingFor(grid128({ second_finder: { name: 'x', bpm: 100, agree: false } }));
    expect(p.source).toBe('tempo');
    expect(p.mood).toBeNull();
    expect(['hype', 'punchy', 'calm']).toContain(p.style);
  });
  it('first clips: hype changes about every beat and fills 30 s with repeats, never the same photo twice in a row', () => {
    const photos = Array.from({ length: 6 }, (_, i) => uuid(i + 1));
    const clips = pacedClips(photos, grid128(), 'hype');
    expect(clips.length).toBeGreaterThan(24);
    expect(clips.length).toBeLessThanOrEqual(48);
    expect(clips[0].lenBeats).toBe(1);
    clips.forEach((c, i) => { if (i) expect(c.photoId).not.toBe(clips[i - 1].photoId); });
    expect(clips[1].startBeat - clips[0].startBeat).toBe(clips[0].lenBeats);
  });
  it('first clips: calm keeps one long clip per photo', () => {
    const photos = [1, 2, 3, 4].map(uuid);
    const clips = pacedClips(photos, grid128(), 'calm');
    expect(clips).toHaveLength(4);
    expect(clips[0].lenBeats * 468.75).toBeGreaterThanOrEqual(2000);
  });
  it('the hype first clips pass the real plan check', () => {
    const photos = Array.from({ length: 6 }, (_, i) => uuid(i + 1));
    const b = slideshowBeatBody(grid128(), pacedClips(photos, grid128(), 'hype'), 'hype', { unit: '1', custom: 3 }, 0, 0, 'zoom_in');
    expect(check(b.request, b.plan).errors).toEqual([]);
  });
});
