// Editing the speed ramps of a video plan (reel-plan/1). No React, no clock.
// Every edit returns a whole plan whose `source` matches its ramps, using the same sum as packages/reel-plan/src/check.ts
// (the server check rejects a difference of more than 1 ms). The server still re-checks the result: this builds, it does not judge.

import type { FullPlan } from './api';
import { frameToMs, msToFrame } from './beat-plan';

export type Ramp = {
  id: string;
  start_ms: number;
  end_ms: number;
  start_frame: number;
  end_frame: number;
  speed_from: number;
  speed_to: number;
  easing: 'linear' | 'smooth';
  [k: string]: unknown;
};

/** The limits of the plan check (MAX_RAMPS, the speed range, and the shortest ramp the planner writes). */
export const MAX_RAMPS = 8;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const MIN_RAMP_FRAMES = 3;
/** The speeds offered as buttons. */
export const SPEED_CHOICES = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;

/** `note`: the edit was made, but not as far as asked (the edge met a neighbour). */
export type Edit = { plan: FullPlan; note?: string } | { error: string };

export const rampsOf = (plan: Pick<FullPlan, 'speed_ramps'>): Ramp[] => ((plan.speed_ramps ?? []) as unknown as Ramp[]).map((r) => ({ ...r }));

/** Source time the plan uses: the Reel length plus what each ramp adds or removes. Same maths as the server check. */
export function sourceUsedMs(totalFrames: number, ramps: Pick<Ramp, 'start_frame' | 'end_frame' | 'speed_from' | 'speed_to'>[]): number {
  return Math.round((totalFrames * 1000) / 30 + ramps.reduce((s, r) => s + ((r.speed_from + r.speed_to) / 2 - 1) * (((r.end_frame - r.start_frame) * 1000) / 30), 0));
}

/** The plan with these ramps: sorted, ms rebuilt from frames, and `source` re-summed so it matches. */
export function withRamps(plan: FullPlan, ramps: Ramp[]): FullPlan {
  const sorted = ramps
    .map((r) => ({ ...r, start_ms: frameToMs(r.start_frame), end_ms: frameToMs(r.end_frame) }))
    .sort((a, b) => a.start_frame - b.start_frame);
  const src = plan.source;
  if (!src) return { ...plan, speed_ramps: sorted as unknown as FullPlan['speed_ramps'] };
  const used = sourceUsedMs(plan.total_frames, sorted);
  return { ...plan, speed_ramps: sorted as unknown as FullPlan['speed_ramps'], source: { ...src, src_end_ms: src.src_start_ms + used, source_used_ms: used } };
}

const clampSpeed = (v: number) => Math.round(Math.min(MAX_SPEED, Math.max(MIN_SPEED, v)) * 100) / 100;

const nextId = (ramps: Ramp[]) => {
  let n = ramps.length + 1;
  while (ramps.some((r) => r.id === `r${n}`)) n++;
  return `r${n}`;
};

/** Beat times (Reel ms) inside the Reel, ascending. */
const inside = (beatsReelMs: number[], totalMs: number) => beatsReelMs.filter((b) => b >= 0 && b <= totalMs);

const nearest = (list: number[], ms: number) => list.reduce((best, b) => (Math.abs(b - ms) < Math.abs(best - ms) ? b : best), list[0] ?? ms);

/**
 * Add a one-bar change at 1x where the person tapped: it starts on the beat at or before the tap and runs 4 beats,
 * cut short by the next ramp or the end of the Reel.
 */
export function addRamp(plan: FullPlan, atMs: number, beatsReelMs: number[]): Edit {
  const ramps = rampsOf(plan);
  if (ramps.length >= MAX_RAMPS) return { error: `At most ${MAX_RAMPS} speed changes. Remove one first.` };
  const totalMs = plan.total_ms;
  const beats = inside(beatsReelMs, totalMs);
  const at = Math.max(0, Math.min(totalMs, atMs));
  const i = beats.reduce((k, b, j) => (b <= at ? j : k), -1);
  const startMs = i >= 0 ? beats[i] : at;
  const start = msToFrame(startMs);
  if (ramps.some((r) => start >= r.start_frame && start < r.end_frame)) return { error: 'That spot already has a speed change. Tap it to edit.' };
  // 4 beats: from the beat at or before the tap, or (tap before the first beat) from the tap to the 4th beat after it.
  const fourth = i >= 0 ? beats[i + 4] : beats.filter((b) => b > at)[3];
  let end = fourth != null ? msToFrame(fourth) : plan.total_frames;
  end = Math.min(end, plan.total_frames);
  for (const r of ramps) if (r.start_frame >= start) end = Math.min(end, r.start_frame);
  if (end - start < MIN_RAMP_FRAMES) return { error: 'There is no room for a speed change here. Try an empty spot.' };
  const ramp: Ramp = { id: nextId(ramps), start_ms: 0, end_ms: 0, start_frame: start, end_frame: end, speed_from: 1, speed_to: 1, easing: 'linear', reason: 'edited' };
  return { plan: withRamps(plan, [...ramps, ramp]) };
}

const STOP_NOTE = 'This edge stops at the next speed change. Move or shorten that one first.';

/** Move one edge to a time (snapped to the nearest beat when `beatsReelMs` is given). It cannot cross a neighbour or leave the Reel. */
export function resizeRamp(plan: FullPlan, id: string, edge: 'start' | 'end', toMs: number, beatsReelMs: number[] | null): Edit {
  const ramps = rampsOf(plan);
  const k = ramps.findIndex((r) => r.id === id);
  if (k < 0) return { error: 'That speed change is gone.' };
  const sorted = [...ramps].sort((a, b) => a.start_frame - b.start_frame);
  const j = sorted.findIndex((r) => r.id === id);
  const r = ramps[k];
  const snapped = beatsReelMs && beatsReelMs.length ? nearest(inside(beatsReelMs, plan.total_ms), toMs) : toMs;
  let f = msToFrame(snapped);
  const want = f;
  let note: string | undefined;
  if (edge === 'start') {
    const lo = j > 0 ? sorted[j - 1].end_frame : 0;
    f = Math.max(lo, Math.min(f, r.end_frame - MIN_RAMP_FRAMES));
    if (r.end_frame - f < MIN_RAMP_FRAMES) return { error: 'A speed change must be at least 3 frames long.' };
    ramps[k] = { ...r, start_frame: f };
    note = f > want && f === lo && j > 0 ? STOP_NOTE : undefined;
  } else {
    const hi = j + 1 < sorted.length ? sorted[j + 1].start_frame : plan.total_frames;
    f = Math.min(hi, Math.max(f, r.start_frame + MIN_RAMP_FRAMES));
    if (f - r.start_frame < MIN_RAMP_FRAMES) return { error: 'A speed change must be at least 3 frames long.' };
    ramps[k] = { ...r, end_frame: f };
    note = f < want && f === hi && j + 1 < sorted.length ? STOP_NOTE : undefined;
  }
  return { plan: withRamps(plan, ramps), ...(note ? { note } : {}) };
}

/** Change the speeds and the easing of one change. Speeds are kept between 0.25x and 4x. */
export function setRamp(plan: FullPlan, id: string, patch: { speed_from?: number; speed_to?: number; easing?: 'linear' | 'smooth' }): Edit {
  const ramps = rampsOf(plan);
  const k = ramps.findIndex((r) => r.id === id);
  if (k < 0) return { error: 'That speed change is gone.' };
  const r = ramps[k];
  ramps[k] = {
    ...r,
    speed_from: patch.speed_from == null ? r.speed_from : clampSpeed(patch.speed_from),
    speed_to: patch.speed_to == null ? r.speed_to : clampSpeed(patch.speed_to),
    easing: patch.easing ?? r.easing,
  };
  return { plan: withRamps(plan, ramps) };
}

export const removeRamp = (plan: FullPlan, id: string): FullPlan => withRamps(plan, rampsOf(plan).filter((r) => r.id !== id));

/** Text for a speed: "0.25x slow-mo", "1x", "2x". */
export const speedLabel = (v: number) => `${Math.round(v * 100) / 100}x${v <= 0.25 ? ' slow-mo' : ''}`;

/** The length line under the lane: the Reel stays as long as the song section, the video used changes. */
export function lengthText(plan: Pick<FullPlan, 'total_ms' | 'source'>): string {
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const reel = `The Reel is ${s(plan.total_ms)}.`;
  if (!plan.source) return reel;
  return `${reel} It uses ${s(plan.source.source_used_ms)} of the video.${plan.total_ms > 90_000 ? ' That is over the 90 s limit.' : plan.total_ms > 80_000 ? ' It is close to the 90 s limit.' : ''}`;
}

/** True when the plan check found errors: such a plan must not be sent with Make the Reel. */
export const hasPlanErrors = (plan: unknown): boolean => ((plan as { errors?: unknown[] } | null)?.errors?.length ?? 0) > 0;
