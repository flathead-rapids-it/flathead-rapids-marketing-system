// Speed ramps, end to end for one video plan:
//  1. a ramp changes the timing of the real file (frame N of the Reel shows a later source frame than without the ramp);
//  2. the portal preview (frameAt in @frys/reel-plan) and the render agree on the source time of every frame.
import { join } from 'node:path';
import { frameAt } from '@frys/reel-plan';
import type { Plan } from '@frys/reel-plan';
import { buildSteps, rampVideoArgs, sourceAt, videoFromPlan } from '../../src/reel-ramp';
import { ff, greyFrames, maybe, tmp } from './harness';

const W = 1080;
const H = 1920;
const BITS = 10;
const FULL = { x: 0, y: 0, w: W, h: H };

/** A video plan of 150 frames: 1x, then 1x to 2x over frames 30-60, then 0.5x over 60-90, then 1x. Source starts at 1000 ms. */
function plan(withRamps: boolean): Plan {
  const ramps = withRamps
    ? [
        { id: 'r1', start_ms: 1000, end_ms: 2000, start_frame: 30, end_frame: 60, speed_from: 1, speed_to: 2, easing: 'linear' as const },
        { id: 'r2', start_ms: 2000, end_ms: 3000, start_frame: 60, end_frame: 90, speed_from: 0.5, speed_to: 0.5, easing: 'linear' as const },
      ]
    : [];
  return {
    schema: 'reel-plan/1', engine_version: 't', plan_id: 't', kind: 'video', fps: 30, total_ms: 5000, total_frames: 150, audio: { audio_id: null, offset_ms: 0 },
    clips: [], speed_ramps: ramps, hits: [], source: { src_start_ms: 1000, src_end_ms: 7000, source_used_ms: 5000, min_speed: 0.5 },
    stats: { cuts: 0, cuts_on_downbeat: 0, max_cut_to_beat_ms: 0, min_hold_ms: 0, max_hold_ms: 0 }, warnings: [], errors: [],
  };
}

describe('preview and render agree on speed ramps (no ffmpeg needed)', () => {
  it('frameAt source time equals the render map at every frame', () => {
    const p = plan(true);
    const steps = buildSteps(p.speed_ramps, p.total_frames);
    for (let n = 0; n < p.total_frames; n++) {
      expect(frameAt(p, n).source_ms as number).toBeCloseTo(p.source!.src_start_ms + sourceAt(steps, n) * 1000, 6);
    }
  });
  it('the ramps make the Reel use a different part of the video than no ramps', () => {
    expect(frameAt(plan(true), 59).source_ms).not.toBeCloseTo(frameAt(plan(false), 59).source_ms as number, 0);
  });
});

function counterClip(file: string, frames: number): void {
  const lum = `if(bitand(floor(N/pow(2,floor(X*${BITS}/W))),1),235,16)`;
  ff(['-f', 'lavfi', '-i', `nullsrc=s=${W}x${H}:r=30,format=yuv420p,geq=lum='${lum}':cb=128:cr=128`, '-frames:v', String(frames), '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '30', '-an', file]);
}

function counters(file: string): number[] {
  return greyFrames(file, W, H).map((g) => {
    let n = 0;
    for (let j = 0; j < BITS; j++) {
      const x = Math.floor(((j + 0.5) * W) / BITS);
      let sum = 0;
      for (const y of [400, 960, 1500]) sum += g[y * W + x];
      if (sum / 3 > 126) n |= 1 << j;
    }
    return n;
  });
}

maybe('a speed ramp changes the frame timing of the real file, as the preview says', () => {
  const t = tmp();
  afterAll(() => t.done());
  it('renders with and without ramps and compares the source frame of each Reel frame', () => {
    const src = join(t.dir, 'src.mp4');
    counterClip(src, 300);
    const render = (p: Plan, name: string): number[] => {
      const v = videoFromPlan(p, FULL);
      if (!v.ok) throw new Error(v.message);
      const out = join(t.dir, name);
      ff(rampVideoArgs(v.value, src, out));
      return counters(out);
    };
    const flat = render(plan(false), 'flat.mp4');
    const ramped = render(plan(true), 'ramped.mp4');
    expect(flat).toHaveLength(150);
    expect(ramped).toHaveLength(150);
    // Without ramps: Reel frame n shows source frame 30 + n (the trim starts at 1000 ms = frame 30).
    for (const n of [0, 40, 100, 149]) expect(Math.abs(flat[n] - (30 + n))).toBeLessThanOrEqual(1);
    // With ramps the Reel shows other frames: the speed-up gains, the 0.5x part crawls.
    expect(ramped[59]).toBeGreaterThan(flat[59] + 10); // speed-up: 15 source frames ahead
    expect(ramped[89] - ramped[61]).toBeLessThan(20); // 0.5x: about 14 source frames in 28 Reel frames, not 28
    expect(flat[89] - flat[61]).toBeGreaterThan(26);
    // The preview names the same source frame (within one source frame) as the file shows.
    const p = plan(true);
    for (let n = 0; n < 150; n += 5) {
      const expected = ((frameAt(p, n).source_ms as number) * 30) / 1000;
      expect(Math.abs(ramped[n] - expected)).toBeLessThanOrEqual(1.5);
    }
  }, 120_000);
});
