// Speed ramps of a video plan as constant-speed steps, for the browser preview.
// A port of buildSteps and sourceAt in services/06-asset-studio/src/reel-ramp.ts (the render). A parity test in Studio
// (test/reel-video-preview-parity.test.ts) keeps the two the same. Ramps are in OUTPUT frames.
import type { Plan } from './types.js';

/** The render makes 30 fps. */
const FPS = 30;
/** Same as MAX_STEPS_PER_RAMP in the render. */
const MAX_STEPS_PER_RAMP = 12;

export interface RampLike { start_frame: number; end_frame: number; speed_from: number; speed_to: number; easing: 'linear' | 'smooth' }
export interface Step { start_frame: number; end_frame: number; speed: number; src_start: number; src_end: number }

const ease = (e: RampLike['easing'], u: number): number => (e === 'smooth' ? u * u * (3 - 2 * u) : u);

export function buildSteps(ramps: RampLike[], totalFrames: number, beatMs = 500): Step[] {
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
      const u = ((a + b) / 2 - r.start_frame) / len;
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

/** Source seconds from the trim start shown at output frame position `f`. */
export function sourceAt(steps: Step[], f: number): number {
  const s = steps.find((x) => f < x.end_frame) ?? steps[steps.length - 1];
  return s.src_start + (s.speed * (f - s.start_frame)) / FPS;
}

/** The video file time in ms for output frame `n`, and the speed there (1 outside a ramp). */
export function videoTimeAt(plan: Plan, steps: Step[], n: number): { sourceMs: number; speed: number } {
  const s = steps.find((x) => n < x.end_frame) ?? steps[steps.length - 1];
  return { sourceMs: (plan.source?.src_start_ms ?? 0) + sourceAt(steps, n) * 1000, speed: s.speed };
}
