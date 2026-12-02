// Video Reel planner: one source clip, speed ramps that end on a hit beat (design 3.3, "Algorithm (video speed ramps)").
import { endCandidates, type Timeline } from './timeline.js';
import { MAX_RAMPS, STYLES } from './styles.js';
import type { Clip, Hit, Message, Plan, PlanRequest, SpeedRamp } from './types.js';
import { clamp, frameToMs, msToFrame } from './util.js';
import type { Draft } from './slideshow.js';

export interface VideoDraft extends Draft {
  ramps: SpeedRamp[];
  source: Plan['source'];
}

const msg = (code: string, message: string): Message => ({ code, message, clip_index: null });
const frameMs = (f: number): number => (f * 1000) / 30;

/** Slowest speed that still shows a new source frame for every output frame (design 4.4 item 6). */
export const smoothFloor = (fps: number): number => (fps < 50 ? 0.5 : Math.max(0.25, 30 / fps));

export interface SpeedLimits {
  min: number;
  max: number;
  floor: number;
  allow: boolean;
}

export function speedLimits(req: PlanRequest): SpeedLimits {
  const v = req.video!;
  const floor = smoothFloor(v.fps);
  return { min: Math.max(v.speed?.min ?? 0.25, floor), max: v.speed?.max ?? 4, floor, allow: v.speed?.allow ?? true };
}

interface Seg {
  startFrame: number;
  endFrame: number;
  from: number;
  to: number;
  easing: 'linear' | 'smooth';
  reason: string;
  hit: number;
}

/** Source time used by a segment: both easings are symmetric around the middle, so it is the average speed. */
const segUsed = (s: Seg): number => ((s.from + s.to) / 2) * frameMs(s.endFrame - s.startFrame);

/** Source time minus output time up to `frame`, summed over the segments that end at or before it. */
export function sourceLead(segs: { startFrame: number; endFrame: number; from: number; to: number }[], frame: number): number {
  let lead = 0;
  for (const s of segs) if (s.endFrame <= frame) lead += (((s.from + s.to) / 2) - 1) * frameMs(s.endFrame - s.startFrame);
  return lead;
}

function groupFor(style: PlanRequest['style'], h: number, tl: Timeline, lim: SpeedLimits, endBeat: number): Seg[] | null {
  const at = (i: number) => (i >= tl.s && i <= endBeat ? msToFrame(tl.t[i]) : null);
  const mk = (a: number | null, b: number | null, from: number, to: number, easing: Seg['easing'], reason: string): Seg | null =>
    a === null || b === null || b - a < 3 ? null : { startFrame: a, endFrame: b, from, to, easing, reason, hit: h };
  const lo = (v: number) => clamp(v, lim.min, lim.max);
  let segs: (Seg | null)[];
  if (style === 'calm') {
    segs = [mk(at(h - 2), at(h), 1, lo(0.6), 'smooth', 'slow_into_section'), mk(at(h), at(h + 2), lo(0.6), lo(0.6), 'linear', 'slow_hold'), mk(at(h + 2), at(h + 3), lo(0.6), 1, 'smooth', 'ease_out')];
  } else if (style === 'punchy') {
    const hf = at(h);
    segs = [mk(at(h - 1), hf, 1, lo(0.5), 'smooth', 'slow_into_hit'), mk(hf, hf === null ? null : hf + 3, lo(0.5), 1, 'linear', 'snap_back')];
    if (hf !== null && at(h + 1) !== null && hf + 3 > (at(h + 1) as number)) return null;
  } else {
    segs = [mk(at(h - 4), at(h), 1, lo(2), 'smooth', 'speed_up_build'), mk(at(h), at(h + 1), lo(0.35), lo(0.35), 'linear', 'slow_hit'), mk(at(h + 1), at(h + 2), lo(0.35), 1, 'smooth', 'ease_out')];
  }
  return segs.every((s) => s) ? (segs as Seg[]) : null;
}

export function planVideo(req: PlanRequest, tl: Timeline): VideoDraft {
  const v = req.video!;
  const lim = speedLimits(req);
  const warnings: Message[] = [];
  const fail = (e: Message): VideoDraft => ({ clips: [], hits: [], warnings, errors: [e], ramps: [], source: null });
  const hi = Math.min(tl.maxEndMs, v.duration_ms);
  if (hi < tl.minEndMs) return fail(msg(v.duration_ms < tl.minEndMs ? 'source_too_short' : 'track_too_short', 'The video or the track is shorter than the 3 second minimum.'));
  const target = clamp(req.length?.target_ms ?? Math.min(v.duration_ms, 30_000), tl.minEndMs, hi);
  const e = endCandidates(tl, target, tl.minEndMs, hi, tl.s + 1)[0];
  if (e === undefined) return fail(msg('track_too_short', 'No beat fits inside the allowed length.'));
  const endFrame = msToFrame(tl.t[e]);
  const outMs = frameMs(endFrame);

  const moments = [...(v.moments ?? [])].sort((a, b) => (b.importance ?? 1) - (a.importance ?? 1) || a.src_ms - b.src_ms);
  const emphasize = req.emphasize_drops !== false;
  const cands: { b: number; score: number }[] = [];
  const seen = new Set<number>();
  const add = (b: number, score: number) => {
    if (b > tl.s && b < e && tl.t[b] > 0 && !seen.has(b)) {
      seen.add(b);
      cands.push({ b, score });
    }
  };
  if (emphasize) for (const [b, s] of tl.drops) add(b, 1000 + s);
  if (req.style === 'calm') tl.secStart.forEach((on, b) => on && add(b, 500));
  tl.down.forEach((on, b) => on && tl.str[b] >= tl.strongAt && add(b, tl.str[b]));
  cands.sort((x, y) => y.score - x.score || x.b - y.b);

  const bars = Math.floor((e - tl.s) / tl.bpb);
  const spacing = STYLES[req.style].rampSpacingBars * tl.bpb;
  const maxGroups = req.style === 'calm' ? 1 : Math.max(1, Math.floor(bars / STYLES[req.style].rampSpacingBars));
  const edgeOk = (srcMs: number) => (v.avoid_src_ranges_ms ?? []).every(([a, b]) => srcMs < a || srcMs > b);

  /** Source start for a set of segments, or null when the source cannot hold them. */
  const resolve = (segs: Seg[], primary: number | null): number | null => {
    const sorted = [...segs].sort((a, b) => a.startFrame - b.startFrame);
    const used = outMs + sorted.reduce((sum, s) => sum + segUsed(s) - frameMs(s.endFrame - s.startFrame), 0);
    let start = 0;
    if (primary !== null && moments.length) start = Math.round(moments[0].src_ms - (frameMs(msToFrame(tl.t[primary])) + sourceLead(sorted, msToFrame(tl.t[primary]))));
    if (start < 0 || start + used > v.duration_ms) return null;
    return sorted.every((s) => edgeOk(start + frameMs(s.startFrame) + sourceLead(sorted, s.startFrame)) && edgeOk(start + frameMs(s.endFrame) + sourceLead(sorted, s.endFrame))) ? start : null;
  };

  let accepted: Seg[] = [];
  let primary: number | null = null;
  let groups = 0;
  let srcStart = 0;
  if (lim.allow) {
    for (const c of cands) {
      if (groups >= maxGroups) break;
      const g = groupFor(req.style, c.b, tl, lim, e);
      if (!g || accepted.length + g.length > MAX_RAMPS) continue;
      const near = accepted.some((s) => Math.abs(s.hit - c.b) < Math.max(spacing, 4) || (g[0].startFrame < s.endFrame && g[g.length - 1].endFrame > s.startFrame));
      if (near) continue;
      const trial = [...accepted, ...g];
      const start = resolve(trial, primary ?? c.b);
      if (start === null) continue;
      accepted = trial;
      primary ??= c.b;
      srcStart = start;
      groups++;
    }
    if (!accepted.length) warnings.push(msg(cands.length ? 'source_too_short' : 'no_drop_found', cands.length ? 'No speed ramp fits inside the source clip, so the Reel plays at normal speed.' : 'The track has no drop or strong downbeat for a speed ramp, so the Reel plays at normal speed.'));
  }
  accepted.sort((a, b) => a.startFrame - b.startFrame);
  if (!accepted.length) srcStart = moments.length ? clamp(moments[0].src_ms - Math.floor(outMs / 2), 0, Math.max(0, v.duration_ms - Math.round(outMs))) : 0;

  const used = Math.round(outMs + accepted.reduce((sum, s) => sum + segUsed(s) - frameMs(s.endFrame - s.startFrame), 0));
  const ramps: SpeedRamp[] = accepted.map((s, i) => ({
    id: `r${i + 1}`,
    start_ms: frameToMs(s.startFrame),
    end_ms: frameToMs(s.endFrame),
    start_frame: s.startFrame,
    end_frame: s.endFrame,
    speed_from: round3(s.from),
    speed_to: round3(s.to),
    easing: s.easing,
    hit_beat_idx: s.hit,
    reason: s.reason,
  }));

  const clip: Clip = {
    index: 0,
    photo_id: null,
    start_frame: 0,
    end_frame: endFrame,
    start_ms: 0,
    end_ms: frameToMs(endFrame),
    start_beat_idx: tl.s,
    length_beats: e - tl.s,
    on_downbeat: tl.down[tl.s],
    transition_in: { type: 'cut', ms: 0 },
    motion: { type: 'still' },
    reasons: ['source_clip'],
  };

  const hitBeats = new Map<number, string>();
  if (emphasize) for (const b of tl.drops.keys()) if (b > tl.s && b < e) hitBeats.set(b, 'drop');
  for (const s of accepted) if (!hitBeats.has(s.hit)) hitBeats.set(s.hit, 'ramp_hit');
  const hits: Hit[] = [...hitBeats.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, 8)
    .map(([b, reason]) => ({ t_ms: frameToMs(msToFrame(tl.t[b])), frame: msToFrame(tl.t[b]), type: 'zoom_pulse' as const, strength: 0.6, beat_idx: b, reason }));

  return { clips: [clip], hits, warnings, errors: [], ramps, source: { src_start_ms: srcStart, src_end_ms: srcStart + used, source_used_ms: used, min_speed: lim.min } };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
