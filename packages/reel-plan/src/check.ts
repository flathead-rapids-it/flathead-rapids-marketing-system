// The rules a plan must satisfy, applied the same way to a freshly planned Reel and to a hand-edited one.
import { motionSafe, pulseLimit } from './motion.js';
import { MAX_CLIPS, MAX_FLASH, MAX_HOLD_MS, MAX_RAMPS, MIN_FRAMES, STYLES } from './styles.js';
import { assertRequest, buildTimeline, PlanInputError, type Timeline } from './timeline.js';
import { planSchema } from './schemas.js';
import { sourceLead, speedLimits } from './video.js';
import { validate } from './validate.js';
import { ENGINE_VERSION, FPS, type Clip, type Hit, type Message, type Plan, type PlanRequest, type SpeedRamp, type Stats } from './types.js';
import { canonical, frameToMs, sha256Hex } from './util.js';

const msg = (code: string, message: string, clip_index: number | null = null): Message => ({ code, message, clip_index });

export interface Body {
  clips: Clip[];
  speed_ramps: SpeedRamp[];
  hits: Hit[];
  source: Plan['source'];
}

/** Rebuilds every ms field from its frame, so a hand edit cannot leave the two out of step. */
export function normalize(b: Body): Body {
  return {
    clips: b.clips.map((c) => ({ ...c, start_ms: frameToMs(c.start_frame), end_ms: frameToMs(c.end_frame) })),
    speed_ramps: b.speed_ramps.map((r) => ({ ...r, start_ms: frameToMs(r.start_frame), end_ms: frameToMs(r.end_frame) })),
    hits: b.hits.map((h) => ({ ...h, t_ms: frameToMs(h.frame) })),
    source: b.source,
  };
}

export function statsOf(tl: Timeline, clips: Clip[]): Stats {
  const cuts = clips.slice(1);
  const holds = clips.map((c) => c.end_frame - c.start_frame).map(frameToMs);
  let worst = 0;
  for (const c of cuts) worst = Math.max(worst, Math.min(...tl.t.map((b) => Math.abs(b - c.start_ms))));
  return {
    cuts: cuts.length,
    cuts_on_downbeat: cuts.filter((c) => tl.down[c.start_beat_idx]).length,
    max_cut_to_beat_ms: worst,
    min_hold_ms: holds.length ? Math.min(...holds) : 0,
    max_hold_ms: holds.length ? Math.max(...holds) : 0,
  };
}

/** Warnings and errors for a plan body. Errors block Render, warnings do not. */
export function findProblems(req: PlanRequest, tl: Timeline, b: Body): { warnings: Message[]; errors: Message[] } {
  const warnings: Message[] = [];
  const errors: Message[] = [];
  const { clips, speed_ramps: ramps, hits } = b;
  const rules = STYLES[req.style];
  const minHold = Math.max(rules.minHoldMs, frameToMs(MIN_FRAMES));
  const total = clips.length ? clips[clips.length - 1].end_frame : 0;
  const totalMs = frameToMs(total);
  const err = (c: string, m: string, i: number | null = null) => errors.push(msg(c, m, i));
  const warn = (c: string, m: string, i: number | null = null) => warnings.push(msg(c, m, i));

  if (!clips.length) err('no_clips', 'The plan has no clips.');
  if (clips.length > MAX_CLIPS) err('too_many_clips', `A Reel can have at most ${MAX_CLIPS} clips.`);
  if (req.kind === 'video' && clips.length !== 1) err('plan_mismatch', 'A video Reel has exactly one clip.');
  if (totalMs < 3000) err('under_3s', `The Reel is ${(totalMs / 1000).toFixed(2)} s. The minimum is 3 s.`);
  if (totalMs > 90_000) err('over_90s', `The Reel is ${(totalMs / 1000).toFixed(1)} s. The maximum is 90 s.`);
  const trackMs = req.grid.analyzed_to_ms - (req.audio_offset_ms ?? 0);
  if (totalMs > trackMs + 1000 / FPS) err('track_too_short', `The Reel runs past the analyzed part of the track (${(trackMs / 1000).toFixed(1)} s).`);

  let prevEnd = 0;
  const photos = new Map((req.photos ?? []).map((p) => [p.id, p]));
  clips.forEach((c, i) => {
    if (c.start_frame !== prevEnd) err('clips_not_contiguous', `Clip ${i + 1} should start where the one before ends (frame ${prevEnd}).`, i);
    if (c.end_frame <= c.start_frame) err('clips_not_monotonic', `Clip ${i + 1} ends before it starts.`, i);
    prevEnd = c.end_frame;
    const holdMs = frameToMs(c.end_frame - c.start_frame);
    if (c.end_frame - c.start_frame < MIN_FRAMES) err('clip_below_min_hold', `Clip ${i + 1} is shorter than ${MIN_FRAMES} frames.`, i);
    else if (holdMs < minHold) warn('clip_below_min_hold', `Clip ${i + 1} is ${holdMs} ms. The ${req.style} style holds at least ${minHold} ms.`, i);
    if (holdMs > MAX_HOLD_MS && req.kind === 'slideshow' && i > 0) warn('clip_above_max_hold', `Clip ${i + 1} is held for ${(holdMs / 1000).toFixed(1)} s. The usual maximum is 8 s.`, i);
    if (i > 0 && req.kind === 'slideshow') {
      const off = Math.min(...tl.t.map((bt) => Math.abs(bt - c.start_ms)));
      if (off > 50) warn('cut_off_beat', `The cut before clip ${i + 1} is ${off} ms from the nearest beat.`, i);
      if (tl.inAvoid(c.start_ms)) err('cut_in_avoid_range', `The cut before clip ${i + 1} falls inside a range to avoid.`, i);
    }
    if (req.kind === 'slideshow') {
      const p = c.photo_id === null ? undefined : photos.get(c.photo_id);
      if (!p) err('unknown_photo', `Clip ${i + 1} uses a photo that is not in the request.`, i);
      else if (!motionSafe(c.motion, p.focus)) err('motion_not_face_safe', `The motion on clip ${i + 1} would push a face out of the safe area.`, i);
    }
  });
  if (clips.length && req.kind === 'slideshow' && clips[0].start_frame !== 0) err('clips_not_contiguous', 'The first clip must start at frame 0.', 0);

  // Hits.
  const perClip = new Map<number, number>();
  const pulseBeats = new Set<number>();
  const flashes: number[] = [];
  for (const h of hits) {
    const ci = clips.findIndex((c) => h.frame >= c.start_frame && h.frame < c.end_frame);
    if (ci < 0) { err('hit_outside_reel', `A hit at frame ${h.frame} is outside the Reel.`); continue; }
    perClip.set(ci, (perClip.get(ci) ?? 0) + 1);
    if (h.type === 'flash') {
      if (h.strength > MAX_FLASH + 1e-9) err('hit_rate_too_high', `A flash at ${h.t_ms} ms is brighter than ${MAX_FLASH}.`, ci);
      flashes.push(h.frame);
    } else {
      if (pulseBeats.has(h.beat_idx)) warn('hit_rate_too_high', `More than one pulse on beat ${h.beat_idx}.`, ci);
      pulseBeats.add(h.beat_idx);
      const c = clips[ci];
      const focus = c.photo_id === null ? undefined : photos.get(c.photo_id)?.focus;
      const frac = (h.frame - c.start_frame) / Math.max(1, c.end_frame - c.start_frame);
      if (req.kind === 'slideshow' && h.strength > pulseLimit(c.motion, frac, focus)) err('motion_not_face_safe', `The pulse at ${h.t_ms} ms is too strong for the face in clip ${ci + 1}.`, ci);
    }
  }
  flashes.sort((x, y) => x - y);
  for (let i = 2; i < flashes.length; i++) if (flashes[i] - flashes[i - 2] < FPS) { err('hit_rate_too_high', 'More than 2 flashes in one second.'); break; }
  for (const [ci, n] of perClip) if (n > 3 && req.kind === 'slideshow') warn('hit_rate_too_high', `Clip ${ci + 1} has ${n} hits. The usual maximum is 3.`, ci);

  // Speed ramps and source.
  if (req.kind === 'slideshow') {
    if (ramps.length || b.source) err('ramps_not_allowed', 'A slideshow has no speed ramps or source clip.');
  } else if (req.video) {
    const lim = speedLimits(req);
    if (ramps.length && !lim.allow) err('ramps_not_allowed', 'Speed changes are switched off for this video.');
    if (ramps.length > MAX_RAMPS) err('too_many_ramps', `At most ${MAX_RAMPS} speed ramps are allowed.`);
    let end = 0;
    for (const r of ramps) {
      if (r.start_frame < end) err('ramps_overlap', `Ramp ${r.id} starts before the one before it ends.`);
      if (r.end_frame <= r.start_frame || r.end_frame > total) err('ramps_overlap', `Ramp ${r.id} has bad edges.`);
      end = Math.max(end, r.end_frame);
      for (const sp of [r.speed_from, r.speed_to]) {
        if (sp < lim.min - 1e-9 && sp >= (req.video.speed?.min ?? 0.25) - 1e-9) warn('speed_below_smooth_limit', `Ramp ${r.id} goes down to ${sp}x, below the smooth limit of ${lim.floor}x for a ${req.video.fps} fps clip.`);
        else if (sp < lim.min - 1e-9 || sp > lim.max + 1e-9) err('speed_out_of_range', `Ramp ${r.id} uses ${sp}x. The allowed range is ${lim.min}x to ${lim.max}x.`);
      }
    }
    const src = b.source;
    if (!src) err('source_too_short', 'A video plan needs its source section.');
    else {
      const used = Math.round((total * 1000) / FPS + ramps.reduce((s, r) => s + ((r.speed_from + r.speed_to) / 2 - 1) * ((r.end_frame - r.start_frame) * 1000) / FPS, 0));
      if (Math.abs(used - src.source_used_ms) > 1 || src.src_end_ms - src.src_start_ms !== src.source_used_ms) err('source_accounting', `The source section says ${src.source_used_ms} ms but the speeds use ${used} ms.`);
      if (src.src_start_ms + used > req.video.duration_ms) err('source_too_short', `The plan needs ${((src.src_start_ms + used) / 1000).toFixed(1)} s of source. The clip has ${(req.video.duration_ms / 1000).toFixed(1)} s.`);
      const segs = ramps.map((r) => ({ startFrame: r.start_frame, endFrame: r.end_frame, from: r.speed_from, to: r.speed_to }));
      for (const r of ramps) for (const f of [r.start_frame, r.end_frame]) {
        const at = src.src_start_ms + (f * 1000) / FPS + sourceLead(segs, f);
        if ((req.video.avoid_src_ranges_ms ?? []).some(([a, z]) => at >= a && at <= z)) err('ramp_in_avoid_range', `An edge of ramp ${r.id} falls inside a source range to avoid.`);
      }
    }
  }

  if (req.grid.confidence.label === 'low') warn('low_confidence', `Beat match is low (${req.grid.confidence.overall}). Cuts may not land on the beat.`);
  if (req.grid.confidence.half_double_risk) warn('half_double_risk', 'The tempo may be half or double what was found.');
  return { warnings, errors };
}

/** Builds the full plan from a body. `id` is filled in by the caller. */
export function assemble(req: PlanRequest, tl: Timeline, body: Body, carriedWarnings: Message[], carriedErrors: Message[], planId: string): Plan {
  const b = normalize(body);
  // A planner failure has no clips; its own error says why, so do not add "no_clips" and "under_3s" on top.
  const found = b.clips.length || !carriedErrors.length ? findProblems(req, tl, b) : { warnings: [], errors: [] };
  const total = b.clips.length ? b.clips[b.clips.length - 1].end_frame : 0;
  const codes = new Set(found.errors.map((e) => `${e.code}:${e.clip_index}`));
  return {
    schema: 'reel-plan/1',
    engine_version: ENGINE_VERSION,
    plan_id: planId,
    kind: req.kind,
    fps: FPS,
    total_ms: frameToMs(total),
    total_frames: total,
    audio: { audio_id: req.grid.audio_id ?? null, offset_ms: req.audio_offset_ms ?? 0 },
    clips: b.clips,
    speed_ramps: b.speed_ramps,
    hits: b.hits,
    source: b.source,
    stats: statsOf(tl, b.clips),
    warnings: [...carriedWarnings, ...found.warnings],
    errors: [...carriedErrors.filter((e) => !codes.has(`${e.code}:${e.clip_index}`)), ...found.errors],
  };
}

/**
 * Checks a plan the user or an agent edited. Returns it again with ms fields rebuilt from frames,
 * recomputed stats, warnings and errors, and a new plan_id. Throws PlanInputError for a bad shape.
 */
export function check(req: PlanRequest, plan: Plan): Plan {
  assertRequest(req);
  const problems = validate(planSchema, plan);
  if (problems.length) throw new PlanInputError(problems);
  const tl = buildTimeline(req);
  const body: Body = { clips: plan.clips, speed_ramps: plan.speed_ramps, hits: plan.hits, source: plan.source };
  const out = assemble(req, tl, body, [], plan.kind !== req.kind ? [msg('plan_mismatch', `The plan is a ${plan.kind} plan but the request is a ${req.kind} request.`)] : [], '');
  const { plan_id: _id, warnings: _w, errors: _e, stats: _s, ...rest } = out;
  out.plan_id = `sha256:${sha256Hex(canonical({ request: req, plan: rest, engine: ENGINE_VERSION }))}`;
  return out;
}
