import { readFileSync } from 'fs';
import { join } from 'path';
import { frameAt } from '../src/preview';
import type { Hit, Motion, Plan } from '../src/types';

const golden = (name: string): Plan => JSON.parse(readFileSync(join(__dirname, 'golden', `${name}.json`), 'utf8'));

/** A small slideshow with fades (the golden plans have hard cuts only). Cuts at 0, 30, 60, 90; fades of 6 and 5 frames. */
function fadePlan(): Plan {
  const motions: Motion[] = [
    { type: 'zoom_in', from: 1, to: 1.2, anchor: { x: 0.3, y: 0.6 } },
    { type: 'pan', scale: 1.3, from: { x: 0.35, y: 0.4 }, to: { x: 0.7, y: 0.55 } },
    { type: 'still' },
    { type: 'zoom_in', from: 1.1, to: 1.3, anchor: { x: 0.5, y: 0.5 } },
  ];
  const cuts = [0, 30, 60, 90];
  const fadeMs = [0, 200, 0, 166.6667];
  const clips = cuts.map((c, i) => ({
    index: i, photo_id: `p${i}`, start_frame: c, end_frame: i < 3 ? cuts[i + 1] : 120, start_ms: 0, end_ms: 0, start_beat_idx: 0, length_beats: 2, on_downbeat: true,
    transition_in: fadeMs[i] ? { type: 'fade' as const, ms: fadeMs[i] } : { type: 'cut' as const, ms: 0 }, motion: motions[i], reasons: [],
  }));
  const hit = (frame: number, type: Hit['type'], strength: number): Hit => ({ t_ms: 0, frame, type, strength, beat_idx: 0, reason: '' });
  return {
    schema: 'reel-plan/1', engine_version: 't', plan_id: 't', kind: 'slideshow', fps: 30, total_ms: 4000, total_frames: 120, audio: { audio_id: null, offset_ms: 0 },
    clips, speed_ramps: [], hits: [hit(0, 'zoom_pulse', 0.5), hit(30, 'zoom_pulse', 1), hit(45, 'flash', 0.2), hit(60, 'zoom_pulse', 0.8), hit(92, 'flash', 0.25)],
    source: null, stats: { cuts: 3, cuts_on_downbeat: 3, max_cut_to_beat_ms: 0, min_hold_ms: 0, max_hold_ms: 0 }, warnings: [], errors: [],
  };
}

describe('frameAt golden: hard cuts', () => {
  for (const name of ['slideshow-calm', 'slideshow-punchy', 'slideshow-hype']) {
    it(`${name}: at each cut frame the incoming photo is on top, at alpha 0.5 (fade) or 1 (hard cut)`, () => {
      const p = golden(name);
      for (const c of p.clips) {
        const at = frameAt(p, c.start_frame);
        const top = at.layers[at.layers.length - 1];
        expect(top.photo_id).toBe(c.photo_id);
        if (c.transition_in.type === 'cut' || c.index === 0) expect(at.layers).toHaveLength(1);
        else expect(top.alpha).toBeGreaterThan(0.3);
        if (c.start_frame > 0) expect(frameAt(p, c.start_frame - 1).layers[0].photo_id).toBe(p.clips[c.index - 1].photo_id);
      }
    });
  }
  it('clamps frames outside the Reel', () => {
    const p = golden('slideshow-calm');
    expect(frameAt(p, -5)).toEqual(frameAt(p, 0));
    expect(frameAt(p, 99999)).toEqual(frameAt(p, p.total_frames - 1));
  });
  it('refuses a video plan without a source', () => {
    expect(() => frameAt({ ...golden('video-calm'), source: null }, 0)).toThrow();
  });
});

describe('frameAt fades', () => {
  const p = fadePlan();
  it('even fade (6 frames, cut at 30): starts 3 frames before, alpha 0.5 at the cut', () => {
    expect(frameAt(p, 26).layers).toHaveLength(1);
    const first = frameAt(p, 27);
    expect(first.layers.map((l) => l.photo_id)).toEqual(['p0', 'p1']);
    expect(first.layers[1].alpha).toBe(0);
    expect(frameAt(p, 30).layers[1].alpha).toBeCloseTo(0.5, 9);
    expect(frameAt(p, 32).layers[1].alpha).toBeCloseTo(5 / 6, 9);
    expect(frameAt(p, 33).layers).toHaveLength(1);
    expect(frameAt(p, 33).layers[0].photo_id).toBe('p1');
  });
  it('odd fade (5 frames, cut at 90): pre = 3 frames before the cut', () => {
    expect(frameAt(p, 86).layers).toHaveLength(1);
    expect(frameAt(p, 87).layers).toHaveLength(2);
    expect(frameAt(p, 90).layers[1].alpha).toBeCloseTo(3 / 5, 9);
    expect(frameAt(p, 91).layers[1].alpha).toBeCloseTo(4 / 5, 9);
    expect(frameAt(p, 92).layers).toHaveLength(1);
  });
  it('hard cut inside the same plan flips at the cut frame', () => {
    expect(frameAt(p, 59).layers[0].photo_id).toBe('p1');
    expect(frameAt(p, 60).layers[0].photo_id).toBe('p2');
  });
});

describe('flash', () => {
  it('flash decays with tau 4 from the hit frame and never exceeds 0.25', () => {
    const p = fadePlan();
    const f92 = frameAt(p, 92); // clip 3 starts on screen at 87; hit 92 is local frame 5
    expect(f92.flash).toBeGreaterThan(0.2);
    for (let n = 0; n < p.total_frames; n++) expect(frameAt(p, n).flash).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(frameAt(p, 91).flash).toBe(0);
  });
});

describe('frameAt for a video plan: speed ramps', () => {
  const p = golden('video-hype');
  const src = (n: number) => frameAt(p, n).source_ms as number;

  it('runs at 1x before the first ramp: source time follows the frame', () => {
    expect(src(0)).toBeCloseTo(p.source!.src_start_ms, 3);
    expect(src(5) - src(0)).toBeCloseTo((5 * 1000) / 30, 1);
    expect(frameAt(p, 3).speed).toBe(1);
  });

  it('moves slower than 1x in a slow ramp and faster in a speed-up ramp', () => {
    const slow = p.speed_ramps.find((r) => r.speed_from === 0.5 && r.speed_to === 0.5)!;
    const mid = Math.floor((slow.start_frame + slow.end_frame) / 2);
    expect(frameAt(p, mid).speed).toBeCloseTo(0.5, 5);
    expect(src(mid + 1) - src(mid)).toBeCloseTo(1000 / 30 / 2, 1);
    const up = p.speed_ramps.find((r) => r.speed_to > r.speed_from && r.speed_to >= 2)!;
    expect(frameAt(p, up.end_frame - 2).speed).toBeGreaterThan(1.5);
  });

  it('ends on the source time the plan says it uses, never going backwards', () => {
    let last = -1;
    for (let n = 0; n < p.total_frames; n++) {
      const t = src(n);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(src(p.total_frames - 1)).toBeLessThanOrEqual(p.source!.src_start_ms + p.source!.source_used_ms + 1000 / 30);
  });

  it('without ramps the source time is the frame time', () => {
    const flat: Plan = { ...p, speed_ramps: [], hits: [] };
    expect(frameAt(flat, 90).source_ms).toBeCloseTo(p.source!.src_start_ms + 3000, 3);
  });
});
