// Parity: frameAt (packages/reel-plan, used by the portal preview) against the Studio render's own functions, evaluated at the same frames.
import { readFileSync } from 'fs';
import { join } from 'path';
import { frameAt, motionAt, pulseTau } from '@frys/reel-plan';
import type { Hit, Motion, Plan } from '@frys/reel-plan';
import { beatTimeline, clipHits, clipMotion, slideshowFromPlan } from '../src/reel-timeline';
import { pulseExpr, pulseValue, tauFrames } from '../src/reel-hits';

const golden = (name: string): Plan => JSON.parse(readFileSync(join(__dirname, '../../../packages/reel-plan/test/golden', `${name}.json`), 'utf8'));

/** A small slideshow with fades (the golden plans have hard cuts only). Cuts at 0, 30, 60, 90; fades of 6 and 5 frames. */
function fadePlan(): Plan {
  const motions: Motion[] = [
    { type: 'zoom_in', from: 1, to: 1.2, anchor: { x: 0.3, y: 0.6 } },
    { type: 'pan', scale: 1.3, from: { x: 0.35, y: 0.4 }, to: { x: 0.7, y: 0.55 } },
    { type: 'still' },
    { type: 'frames', from: { cx: 0.5, cy: 0.5, zoom: 1.3 }, to: { cx: 0.3, cy: 0.45, zoom: 1.05 }, ease: 'in_out' },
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

// Evaluates an ffmpeg expression with iw = ih = 1, so x and y come out as fractions of the photo.
function evalExpr(expr: string, vars: Record<string, number>): number {
  const fn = new Function('max', 'min', 'gte', 'exp', ...Object.keys(vars), `return ${expr};`);
  return fn(Math.max, Math.min, (a: number, b: number) => (a >= b ? 1 : 0), Math.exp, ...Object.values(vars));
}

describe('parity with the Studio render', () => {
  const plans: [string, Plan][] = [['fades and pulses', fadePlan()], ['golden hype', golden('slideshow-hype')], ['golden punchy', golden('slideshow-punchy')]];
  for (const [name, p] of plans) {
    it(`${name}: zoom, origin and flash match clipMotion / pulseExpr at every frame`, () => {
      const s = slideshowFromPlan(p);
      if (!s.ok) throw new Error(s.message);
      const tl = beatTimeline(s.value);
      const tau = tauFrames(15);
      let checked = 0;
      for (let n = 0; n < p.total_frames; n++) {
        const got = frameAt(p, n);
        for (const layer of got.layers) {
          const i = p.clips.findIndex((c, k) => c.photo_id === layer.photo_id && n >= tl.offsets[k] && n < tl.offsets[k] + tl.lengths[k]);
          expect(i).toBeGreaterThanOrEqual(0);
          const on = n - tl.offsets[i];
          expect(on).toBeGreaterThanOrEqual(0);
          expect(on).toBeLessThan(tl.lengths[i]);
          const { hits } = clipHits(s.value, tl, i);
          const m = clipMotion(s.value.clips[i].motion, tl.lengths[i], pulseExpr(hits, 'on', tau));
          const z = Math.max(1, evalExpr(m.z, { on }));
          expect(layer.zoom).toBeCloseTo(z, 9);
          expect(layer.originX).toBeCloseTo(evalExpr(m.x, { on, iw: 1, ih: 1, zoom: z }), 9);
          expect(layer.originY).toBeCloseTo(evalExpr(m.y, { on, iw: 1, ih: 1, zoom: z }), 9);
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(p.total_frames);
    });
  }
  it('every ease matches the preview at every frame', () => {
    for (const ease of ['linear', 'in', 'out', 'in_out'] as const) {
      const m: Motion = { type: 'frames', from: { cx: 0.6, cy: 0.5, zoom: 1.1 }, to: { cx: 0.35, cy: 0.55, zoom: 1.4 }, ease };
      const e = clipMotion(m, 45, '');
      for (let on = 0; on < 45; on++) {
        const want = motionAt(m, on, 45, 0);
        const z = evalExpr(e.z, { on });
        expect(want.zoom).toBeCloseTo(z, 9);
        expect(want.originX).toBeCloseTo(evalExpr(e.x, { on, iw: 1, ih: 1, zoom: z }), 9);
        expect(want.originY).toBeCloseTo(evalExpr(e.y, { on, iw: 1, ih: 1, zoom: z }), 9);
      }
    }
  });
  it('pulse term equals Studio pulseValue', () => {
    const tau = pulseTau(15);
    expect(tau).toBe(tauFrames(15));
    const hit = { frame: 10, type: 'zoom_pulse' as const, strength: 0.7 };
    for (const on of [0, 9, 10, 11, 20]) {
      const base = motionAt({ type: 'still' }, on, 100, 0).zoom;
      const pulsed = motionAt({ type: 'still' }, on, 100, pulseValue(hit, on, tau)).zoom;
      expect(pulsed - base).toBeCloseTo(pulseValue(hit, on, tau), 12);
    }
  });
});
