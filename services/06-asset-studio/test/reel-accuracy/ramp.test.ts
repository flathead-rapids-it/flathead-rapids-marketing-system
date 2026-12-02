// Speed ramps on real ffmpeg. The source is a clip whose every frame draws its own frame number as bright and dark cells
// (a counter that survives H.264). We read the counter back from each output frame and compare it with the ramp map.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkOutput, parseMediaInfo } from '../../src/reel-args';
import { type BeatVideo, buildSteps, rampVideoArgs, setptsExpr, sourceAt } from '../../src/reel-ramp';
import { ff, greyFrames, info, maybe, tmp, version } from './harness';

const BITS = 10; // counts to 1023
const W = 1080;
const H = 1920;

/** A 1080x1920 clip of `frames` frames at `fps`. Frame N has bit j of N lit in the j-th vertical stripe (stripe = 108 px). */
function counterClip(file: string, fps: number, frames: number): void {
  const lum = `if(bitand(floor(N/pow(2,floor(X*${BITS}/W))),1),235,16)`;
  ff(['-f', 'lavfi', '-i', `nullsrc=s=${W}x${H}:r=${fps},format=yuv420p,geq=lum='${lum}':cb=128:cr=128`, '-frames:v', String(frames), '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '30', '-an', file]);
}

/** Reads the counter of every frame: sample the middle of each stripe. */
function readCounters(file: string): number[] {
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

const FULL = { x: 0, y: 0, w: W, h: H };
const ramp = (a: number, b: number, from: number, to: number, easing: 'linear' | 'smooth' = 'smooth') => ({ start_frame: a, end_frame: b, speed_from: from, speed_to: to, easing });

maybe('speed ramps on real ffmpeg', () => {
  const t = tmp();
  const report: string[] = [];
  afterAll(() => {
    t.done();
    // eslint-disable-next-line no-console
    console.log(`[accuracy] ramps: ${version}\n${report.join('\n')}`);
  });

  const run = (name: string, srcFps: number, v: BeatVideo, srcFrames: number) => {
    const src = join(t.dir, `${name}-src.mp4`);
    counterClip(src, srcFps, srcFrames);
    const out = join(t.dir, `${name}.mp4`);
    ff(rampVideoArgs(v, src, out));
    const steps = buildSteps(v.ramps, v.total_frames);
    const first = Math.round((v.src_start_ms * srcFps) / 1000);
    const seen = readCounters(out);
    expect(seen).toHaveLength(v.total_frames); // 0 frames of drift in length
    const errs = seen.map((c, n) => c - (first + sourceAt(steps, n) * srcFps));
    const worst = Math.max(...errs.map(Math.abs));
    const bad = checkOutput(parseMediaInfo(info(out)), Math.round((v.total_frames * 1000) / 30), statSync(out).size, readFileSync(out).subarray(0, 65536));
    expect(bad).toEqual([]);
    return { seen, errs, worst, steps };
  };

  it('60 fps source: slow into a drop (1x to 0.5x, hold, back to 1x) stays within one source frame', () => {
    const v: BeatVideo = { src_start_ms: 1000, crop: FULL, total_frames: 150, hits: [], ramps: [ramp(45, 60, 1, 0.5), ramp(60, 90, 0.5, 0.5, 'linear'), ramp(90, 105, 0.5, 1)] };
    const { worst, errs, seen } = run('slow', 60, v, 480);
    expect(worst).toBeLessThan(1);
    expect(Math.max(...errs)).toBeLessThan(0.1); // never ahead of the map (0.5 ms of EPS is about 0.03 source frames)
    expect(seen[0]).toBe(60);
    expect(seen.every((c, n) => n === 0 || c >= seen[n - 1])).toBe(true); // never goes backwards
    const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length);
    report.push(`60 fps source, ramp 1x to 0.5x, hold, back: ${v.total_frames} of ${v.total_frames} frames; worst error ${worst.toFixed(2)} source frames, rms ${rms.toFixed(2)}`);
  });

  it('60 fps source: speed-up through a build (1x to 2x), then 0.35x hit', () => {
    const v: BeatVideo = { src_start_ms: 500, crop: FULL, total_frames: 180, hits: [], ramps: [ramp(30, 90, 1, 2), ramp(90, 120, 0.35, 0.35, 'linear'), ramp(120, 135, 0.35, 1)] };
    const { worst, errs } = run('fast', 60, v, 640);
    expect(worst).toBeLessThanOrEqual(1);
    const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length);
    report.push(`60 fps source, ramp 1x to 2x, jump to 0.35x, back: worst error ${worst.toFixed(2)} source frames, rms ${rms.toFixed(2)}`);
  });

  it('30 fps source, no ramps: every output frame is the matching source frame', () => {
    const v: BeatVideo = { src_start_ms: 0, crop: FULL, total_frames: 100, hits: [], ramps: [] };
    const { worst } = run('plain', 30, v, 140);
    expect(worst).toBeLessThanOrEqual(0.5);
  });

  it('8 ramps (the maximum) compile to one setpts expression ffmpeg accepts, and stay within one source frame', () => {
    const ramps = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ramp(30 + k * 50, 30 + k * 50 + 30, k % 2 ? 1.5 : 1, k % 2 ? 1 : 0.5));
    const v: BeatVideo = { src_start_ms: 0, crop: FULL, total_frames: 450, hits: [], ramps };
    const steps = buildSteps(ramps, 450);
    const expr = setptsExpr(steps);
    const { worst } = run('eight', 60, v, 1000);
    expect(worst).toBeLessThan(1);
    report.push(`8 ramps: ${steps.length} steps, setpts expression ${expr.length} characters; worst error ${worst.toFixed(2)} source frames`);
  });

  it('a zoom pulse hit renders to the planned length', () => {
    const v: BeatVideo = { src_start_ms: 0, crop: FULL, total_frames: 120, hits: [{ frame: 60, type: 'zoom_pulse', strength: 1 }], ramps: [ramp(40, 60, 1, 0.5)] };
    const { worst } = run('hit', 60, v, 400);
    expect(worst).toBeLessThanOrEqual(1);
  });
});
