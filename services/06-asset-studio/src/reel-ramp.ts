// Speed ramps for a video Reel (beat design 4.4). Ramps are given in OUTPUT time (frames of the finished Reel).
// We build a continuous piecewise-linear map between source time S and output time T, and write it as ONE setpts expression:
//   T(u) = u / s_1 + sum over later steps k of (1/s_k - 1/s_(k-1)) * max(0, u - S_(k-1))
// where u is the source time of a frame and s_k the (constant) speed of step k. A sum of hinge terms has no nesting, so it stays flat
// however many steps there are. The `fps=30:round=up` filter that follows keeps, for every output slot n/30, the latest source frame at or before it
// (so the picture is always less than one source frame behind the map; `round=near` measured up to 2 source frames AHEAD at 2x speed).
import { BASE, AUDIO_OUT, FPS, HEIGHT, NORMALISE, SILENCE, TAIL, VIDEO_OUT, WIDTH, secondsMs, seconds, type Crop } from './reel-args';
import type { Hit, Plan } from '@frys/reel-plan';
import { type HitInput, pulseExpr, tauFrames } from './reel-hits';
import type { Result } from './reel-timeline';
import { withLook } from './reel-looks';
import { overlayInputArgs, videoWithOverlays, type PreparedOverlay } from './reel-overlays';

export const MAX_RAMPS = 8;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const MAX_VIDEO_HITS = 8;
/** At most this many constant-speed steps per ramp (design 4.4 item 4), so the setpts expression stays near 100 terms. */
export const MAX_STEPS_PER_RAMP = 12;

export interface RampInput {
  start_frame: number;
  end_frame: number;
  speed_from: number;
  speed_to: number;
  easing: 'linear' | 'smooth';
}

/** One stretch with constant speed. Frames are output frames. */
export interface Step { start_frame: number; end_frame: number; speed: number; src_start: number; src_end: number }

const ease = (e: RampInput['easing'], u: number): number => (e === 'smooth' ? u * u * (3 - 2 * u) : u);

/** Steps of at most min(100 ms, beat/8), at least one frame, at most 12 per ramp (a long ramp gets longer steps). Gaps between ramps run at 1x. Source seconds accumulate: S_k = S_(k-1) + speed_k * dt. */
export function buildSteps(ramps: RampInput[], totalFrames: number, beatMs = 500): Step[] {
  const stepFrames = Math.max(1, Math.floor((Math.min(100, beatMs / 8) * FPS) / 1000));
  const raw: { a: number; b: number; speed: number }[] = [];
  let at = 0;
  const gap = (to: number) => { if (to > at) raw.push({ a: at, b: to, speed: 1 }); };
  for (const r of ramps) {
    gap(r.start_frame);
    const len = r.end_frame - r.start_frame;
    const flat = r.speed_from === r.speed_to;
    const stepLen = flat ? len : Math.max(stepFrames, Math.ceil(len / MAX_STEPS_PER_RAMP));
    for (let a = r.start_frame; a < r.end_frame; a += stepLen) {
      const b = Math.min(r.end_frame, a + stepLen);
      const u = ((a + b) / 2 - r.start_frame) / len; // midpoint: exact for linear, and for smoothstep the paired midpoints average to the true mean
      raw.push({ a, b, speed: r.speed_from + (r.speed_to - r.speed_from) * ease(r.easing, u) });
    }
    at = r.end_frame;
  }
  gap(totalFrames);
  const steps: Step[] = [];
  let src = 0;
  for (const s of raw) {
    const prev = steps[steps.length - 1];
    const end = src + (s.speed * (s.b - s.a)) / FPS;
    if (prev && Math.abs(prev.speed - s.speed) < 1e-9) { prev.end_frame = s.b; prev.src_end = end; } else steps.push({ start_frame: s.a, end_frame: s.b, speed: s.speed, src_start: src, src_end: end });
    src = end;
  }
  return steps;
}

/** Source time (seconds from the trim start) shown at output frame position `f` (may be fractional). */
export function sourceAt(steps: Step[], f: number): number {
  const s = steps.find((x) => f < x.end_frame) ?? steps[steps.length - 1];
  return s.src_start + (s.speed * (f - s.start_frame)) / FPS;
}

/** Source seconds used by the whole Reel. */
export const sourceUsed = (steps: Step[]): number => steps[steps.length - 1].src_end;

/** Taken off every output time, so a frame that belongs exactly on a slot boundary is not pushed to the next slot by float noise. */
const EPS = 0.0005;
const c = (v: number): string => String(Number(v.toFixed(9)));

/** `setpts` expression text (without the quotes). It returns output time in seconds divided by the time base, as setpts needs. */
export function setptsExpr(steps: Step[]): string {
  const u = '(T-STARTT)';
  const terms = [`${u}*${c(1 / steps[0].speed)}`];
  for (let k = 1; k < steps.length; k++) {
    const dk = 1 / steps[k].speed - 1 / steps[k - 1].speed;
    terms.push(`${c(dk)}*max(0,${u}-${c(steps[k].src_start)})`);
  }
  return `(${terms.join('+')}-${EPS})/TB`;
}

/** The same function as plain code: output seconds for a source time u. For tests and the accuracy harness. */
export function outputTimeAt(steps: Step[], u: number): number {
  let t = u / steps[0].speed;
  for (let k = 1; k < steps.length; k++) t += (1 / steps[k].speed - 1 / steps[k - 1].speed) * Math.max(0, u - steps[k].src_start);
  return t;
}

export interface BeatVideo {
  src_start_ms: number;
  crop: Crop;
  total_frames: number;
  ramps: RampInput[];
  hits: HitInput[];
}

/** Reads a video plan (`reel-plan/1`, kind video). The crop comes from the caller (it is not part of the plan). */
export function videoFromPlan(plan: Plan, crop: Crop, srcMs?: number): Result<BeatVideo> {
  if (plan?.schema !== 'reel-plan/1' || plan.kind !== 'video' || !plan.source) return { ok: false, message: 'not a video plan' };
  if (plan.errors?.length) return { ok: false, message: `plan has errors: ${plan.errors[0].code}` };
  if (plan.fps !== FPS) return { ok: false, message: `plan is ${plan.fps} fps, the render makes ${FPS}` };
  const ramps: RampInput[] = plan.speed_ramps.map((r) => ({ start_frame: r.start_frame, end_frame: r.end_frame, speed_from: r.speed_from, speed_to: r.speed_to, easing: r.easing }));
  const hits: HitInput[] = (plan.hits as Hit[]).map((h) => ({ frame: h.frame, type: h.type, strength: h.strength }));
  const value: BeatVideo = { src_start_ms: plan.source.src_start_ms, crop, total_frames: plan.total_frames, ramps, hits };
  const problem = checkRamps(value, srcMs);
  return problem ? { ok: false, message: problem } : { ok: true, value };
}

/** First problem found, or null. `srcMs` is the source file's length when known. */
export function checkRamps(v: BeatVideo, srcMs?: number): string | null {
  const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);
  if (!isInt(v.total_frames) || v.total_frames < 3 * FPS || v.total_frames > 90 * FPS) return 'total length must be 3 to 90 seconds';
  if (!isInt(v.src_start_ms) || v.src_start_ms < 0) return 'src_start_ms must be whole milliseconds';
  if (v.ramps.length > MAX_RAMPS) return `at most ${MAX_RAMPS} speed ramps`;
  let at = 0;
  for (const [i, r] of v.ramps.entries()) {
    if (![r.start_frame, r.end_frame].every(isInt) || r.start_frame < at || r.end_frame <= r.start_frame || r.end_frame > v.total_frames) return `ramp ${i} must be ordered, inside the Reel, and not overlap`;
    for (const s of [r.speed_from, r.speed_to]) if (!(s >= MIN_SPEED && s <= MAX_SPEED)) return `ramp ${i} speed must be ${MIN_SPEED} to ${MAX_SPEED}`;
    if (r.easing !== 'linear' && r.easing !== 'smooth') return `ramp ${i} has an unknown easing`;
    at = r.end_frame;
  }
  if (v.hits.length > MAX_VIDEO_HITS) return `at most ${MAX_VIDEO_HITS} hits`;
  for (const h of v.hits) if (!isInt(h.frame) || h.frame < 0 || h.frame >= v.total_frames || !(h.strength >= 0 && h.strength <= 1)) return 'a hit is outside the Reel or has a bad strength';
  if (srcMs !== undefined) {
    const used = sourceUsed(buildSteps(v.ramps, v.total_frames));
    if (v.src_start_ms + used * 1000 > srcMs) return `the ramps need ${Math.round(used * 1000)} ms of source from ${v.src_start_ms} ms, but the clip is ${srcMs} ms`;
  }
  return null;
}

/**
 * Trim, retime, crop and scale a video with speed ramps. The result is silent: a Reel with a speed ramp drops the clip's own sound (design 4.4 item 7).
 * Order: setpts and fps first (so 1080p scaling runs on 30 frames a second, not 60), then crop and scale.
 * Slow motion repeats frames: smooth only when the source has enough frames (design 4.4 item 6).
 */
export function rampVideoArgs(v: BeatVideo, input: string, output: string, opts: { beatMs?: number; beatFrames?: number; overlays?: PreparedOverlay[]; look?: string } = {}): string[] {
  const steps = buildSteps(v.ramps, v.total_frames, opts.beatMs);
  const used = sourceUsed(steps);
  const outDur = seconds(v.total_frames);
  // Read a little past the last source frame we need, so the last output frame never has to repeat for lack of input.
  const readMs = Math.ceil(used * 1000) + 200;
  const { x, y, w, h } = v.crop;
  const tau = tauFrames(opts.beatFrames ?? 15);
  const pulses = pulseExpr(v.hits, 'n', tau);
  const zoom = pulses ? `scale=w='trunc(${WIDTH}*(1+${pulses})/2)*2':h=-2:eval=frame:flags=bicubic,crop=${WIDTH}:${HEIGHT},` : '';
  const vf = [
    `setpts='${setptsExpr(steps)}'`,
    `fps=${FPS}:round=up:start_time=0`,
    `crop=${w}:${h}:${x}:${y}`,
    `scale=${WIDTH}:${HEIGHT}:flags=lanczos`,
    `setsar=1`,
  ].join(',') + `,${zoom}${withLook(opts.look, NORMALISE)}`;
  const head = [...BASE, '-ss', secondsMs(v.src_start_ms), '-t', secondsMs(readMs), '-i', input, '-f', 'lavfi', '-t', outDur, '-i', SILENCE];
  // With overlays the one -vf chain becomes the first part of a graph (inputs: video, silence, then the overlay PNGs).
  const g = opts.overlays?.length ? videoWithOverlays(vf, opts.overlays, 2) : null;
  const picture = g ? [...overlayInputArgs(opts.overlays), '-filter_complex', g.graph, '-map', g.label, '-map', '1:a:0'] : ['-map', '0:v:0', '-map', '1:a:0', '-vf', vf];
  return [...head, ...picture, ...VIDEO_OUT, '-r', String(FPS), '-fps_mode', 'cfr', ...AUDIO_OUT, ...TAIL, '-t', outDur, output];
}
