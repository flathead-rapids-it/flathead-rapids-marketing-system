// Slideshow planner: dynamic programming over beat indexes (design 3.3, "Algorithm (slideshow)").
import { octaveFactor, workingBpm } from './mood.js';
import { planMotion, pulseStrength } from './motion.js';
import { endCandidates, type Timeline } from './timeline.js';
import { MAX_CLIPS, MAX_FLASH, MAX_HOLD_MS, MIN_FRAMES, STYLES } from './styles.js';
import type { Clip, Hit, Message, PhotoInput, PlanRequest, SnapUnit } from './types.js';
import { clamp, frameToMs, msToFrame } from './util.js';

export interface Draft {
  clips: Clip[];
  hits: Hit[];
  warnings: Message[];
  errors: Message[];
}

const msg = (code: string, message: string, clip_index: number | null = null): Message => ({ code, message, clip_index });

const SNAP_BEATS: Record<SnapUnit, number | undefined> = { auto: undefined, '1_beat': 1, '2_beats': 2, '4_beats': 4, bar: undefined };

/** Candidate end beats tried before giving up. Each try is a DP of at most 48 x 400 x 32 steps. */
const END_TRIES = 12;

export function planSlideshow(req: PlanRequest, tl: Timeline): Draft {
  const rules = STYLES[req.style];
  const warnings: Message[] = [];
  const empty = (e: Message): Draft => ({ clips: [], hits: [], warnings, errors: [e] });
  const all = req.photos as PhotoInput[];
  const bpm = req.grid.bpm;
  const minHold = Math.max(rules.minHoldMs, frameToMs(MIN_FRAMES));
  const unit = req.snap?.unit ?? 'auto';
  // The cut rate is set in beats of the working tempo (one octave, 80 to 160), so a grid found at half or double
  // the real tempo gives the same cut rate in seconds. k grid beats make one working beat.
  const k = octaveFactor(bpm);
  const inGrid = (n: number): number => Math.max(1, Math.round(n * k));
  const unitBeats = SNAP_BEATS[unit];
  const snapBeats = unit === 'bar' ? tl.bpb : unitBeats === undefined ? undefined : inGrid(unitBeats);
  const baseBeats = snapBeats ?? inGrid(req.style === 'calm' ? (workingBpm(bpm) > 120 ? 8 : 4) : req.style === 'punchy' ? 2 : 1);

  if (tl.L <= tl.s || tl.maxEndMs < tl.minEndMs) return empty(msg('track_too_short', 'The track is too short for a Reel of at least 3 seconds.'));

  // How many clips, and how long.
  const reuse = req.allow_reuse ?? req.style === 'hype';
  let N = all.length;
  const minBeats = Math.ceil(minHold / tl.beatLen);
  const minSpan = minBeats * tl.beatLen; // shortest hold once rounded up to whole beats
  const baseHold = Math.max(baseBeats * tl.beatLen, minSpan);
  const wanted = req.length?.target_ms ?? N * baseHold;
  let target = clamp(wanted, tl.minEndMs, tl.maxEndMs);
  if (req.length?.target_ms !== undefined && req.length.target_ms > tl.maxEndMs) {
    warnings.push(msg('track_too_short', `The track allows ${(tl.maxEndMs / 1000).toFixed(1)} s, shorter than the ${(req.length.target_ms / 1000).toFixed(1)} s asked for.`));
  }
  if (reuse) N = clamp(Math.round(target / baseHold), all.length, MAX_CLIPS);
  if (N * minSpan > tl.maxEndMs) {
    N = Math.max(1, Math.floor(tl.maxEndMs / minSpan));
    warnings.push(msg('too_many_photos', `Only ${N} of ${all.length} photos fit at the shortest hold of ${(minHold / 1000).toFixed(2)} s. The rest are left out.`));
  }
  if (target < N * minSpan) {
    target = N * minSpan;
    if (req.length?.target_ms !== undefined) warnings.push(msg('length_reduced', `${N} photos need at least ${(target / 1000).toFixed(1)} s at the shortest hold, so the Reel is longer than the ${(req.length.target_ms / 1000).toFixed(1)} s asked for.`));
  }
  const hi = Math.min(tl.maxEndMs, N * MAX_HOLD_MS);
  if (target > hi) {
    target = hi;
    warnings.push(msg('length_reduced', `${N} photos can fill at most ${(hi / 1000).toFixed(1)} s at the longest hold of 8 s.`));
  }
  const photoAt = (k: number): PhotoInput => all[k % all.length];
  const pinFor = (k: number): number => (req.pins ?? []).find((p) => p.photo_id === photoAt(k).id)?.min_beats ?? 1;

  const t = tl.t;
  const scoreOf = (b: number): number =>
    (tl.down[b] ? 30 : 0) + Math.floor(tl.str[b] / 4) + (tl.secStart[b] ? 25 : 0) + (tl.drops.has(b) ? 60 : 0) - (b < req.grid.first_stable_beat_idx ? 40 : 0);

  const targetBeats = (k: number, a: number, b: number, forced: Set<number>): number => {
    let want = baseBeats;
    if (snapBeats === undefined) {
      if (req.style === 'punchy' && (tl.secStart[a] || photoAt(k).role === 'hero')) want = inGrid(4);
      if (req.style === 'hype' && tl.secStart[a]) want = inGrid(2);
    }
    if (req.style !== 'calm' && forced.has(b)) want = Math.max(want, tl.bpb);
    return want;
  };

  const solve = (e: number, forced: Set<number>, allowAvoid: boolean): number[] | null => {
    const cntF = new Int32Array(tl.n + 1);
    for (let i = 0; i < tl.n; i++) cntF[i + 1] = cntF[i] + (forced.has(i) ? 1 : 0);
    const forcedBetween = (a: number, b: number) => cntF[b] - cntF[a + 1]; // forced beats strictly between a and b
    const INF = Number.POSITIVE_INFINITY;
    const dp: Float64Array[] = [];
    const par: Int32Array[] = [];
    for (let k = 0; k <= N; k++) {
      dp.push(new Float64Array(tl.n).fill(INF));
      par.push(new Int32Array(tl.n).fill(-1));
    }
    dp[0][tl.s] = 0;
    for (let k = 0; k < N; k++) {
      const last = k === N - 1;
      for (let b = tl.s + 1; b <= (last ? e : e - 1); b++) {
        if (last && b !== e) continue;
        const bCost = last ? 0 : (tl.down[b] ? 0 : rules.offDownbeatPenalty) - scoreOf(b) + (tl.inAvoid(t[b]) ? (allowAvoid ? 1000 : INF) : 0);
        if (bCost === INF) continue;
        for (let a = b - 1; a >= tl.s; a--) {
          if (t[b] - t[a] > MAX_HOLD_MS) break;
          if (dp[k][a] === INF) continue;
          const len = k === 0 ? t[b] : t[b] - t[a];
          if (len < minHold || b - a < pinFor(k) || forcedBetween(a, b) > 0) continue;
          const d = b - a - targetBeats(k, a, b, forced);
          // Linear pull toward the style's hold, plus a small square so extra time spreads evenly over the clips.
          const c = dp[k][a] + Math.abs(d) * 10 + d * d + bCost;
          // "<=" while scanning a downwards keeps the earliest a on a tie.
          if (c <= dp[k + 1][b]) {
            dp[k + 1][b] = c;
            par[k + 1][b] = a;
          }
        }
      }
    }
    if (dp[N][e] === INF) return null;
    const cuts = [e];
    for (let k = N, b = e; k > 0; k--) cuts.unshift((b = par[k][b]));
    return cuts;
  };

  // Drops become hard cut points while that stays possible, strongest first.
  const dropsFor = (e: number): Set<number> => {
    const forced = new Set<number>();
    if (req.emphasize_drops === false || N < 2) return forced;
    const cand = [...tl.drops.entries()].filter(([i]) => i > tl.s && i < e && !tl.inAvoid(t[i])).sort((x, y) => y[1] - x[1] || x[0] - y[0]);
    for (const [i] of cand) {
      if (forced.size >= N - 1) break;
      const pts = [...forced, i].sort((x, y) => x - y);
      const ok = t[pts[0]] >= minHold && pts.every((p, j) => (j === 0 ? true : t[p] - t[pts[j - 1]] >= minHold)) && t[e] - t[pts[pts.length - 1]] >= minHold;
      if (ok) forced.add(i);
    }
    return forced;
  };

  let cuts: number[] | null = null;
  const lo = tl.minEndMs;
  const tries = endCandidates(tl, target, lo, hi, tl.s + N * minBeats).slice(0, END_TRIES);
  for (const allowAvoid of [false, true]) {
    for (const e of tries) {
      const forced = dropsFor(e);
      cuts = solve(e, forced, allowAvoid);
      if (!cuts && forced.size) cuts = solve(e, new Set(), allowAvoid);
      if (cuts) break;
    }
    if (cuts) break;
  }
  if (!cuts) return empty(msg('no_feasible_plan', 'No cut list fits these photos, this track and the length limits. Try fewer photos or a wider length range.'));
  if (req.emphasize_drops !== false && N > 1) {
    const end = cuts[cuts.length - 1];
    const inside = [...tl.drops.keys()].filter((i) => i > tl.s && i < end);
    if (!inside.length) warnings.push(msg('no_drop_found', 'The track has no drop inside this Reel.'));
    else if (!inside.some((i) => cuts!.includes(i))) warnings.push(msg('no_drop_found', 'A drop in the Reel could not get its own cut with these photos.'));
  }

  // Clips.
  const fadeFrames = Math.floor((Math.min(500, 0.5 * tl.beatLen) * 30) / 1000);
  const frameOf = (b: number) => msToFrame(t[b]);
  const clips: Clip[] = [];
  for (let k = 0; k < N; k++) {
    const a = cuts[k];
    const b = cuts[k + 1];
    const startFrame = k === 0 ? 0 : frameOf(a);
    const endFrame = frameOf(b);
    const photo = photoAt(k);
    const reasons: string[] = [];
    if (k === 0) reasons.push('first_clip');
    if (k === 0 && t[a] > 1500) reasons.push('loose_intro');
    if (tl.down[a]) reasons.push('downbeat');
    if (k > 0 && tl.secStart[a]) reasons.push('section_start');
    if (tl.drops.has(a) && k > 0) reasons.push('drop');
    if (photo.role === 'hero') reasons.push('hero');
    const fade = k > 0 && fadeFrames >= 1 && (req.style === 'calm' || (req.style === 'punchy' && tl.secStart[a]));
    clips.push({
      index: k,
      photo_id: photo.id,
      start_frame: startFrame,
      end_frame: endFrame,
      start_ms: frameToMs(startFrame),
      end_ms: frameToMs(endFrame),
      start_beat_idx: a,
      length_beats: b - a,
      on_downbeat: tl.down[a],
      transition_in: fade ? { type: 'fade', ms: frameToMs(fadeFrames) } : { type: 'cut', ms: 0 },
      motion: planMotion(req.style, k, frameToMs(endFrame - startFrame), photo.focus),
      reasons,
    });
  }

  return { clips, hits: planHits(req, tl, clips, cuts), warnings, errors: [] };
}

/** Hits (design 3.3 style table). At most 3 per clip, one pulse per beat, flashes 500 ms apart, flash at most 0.25. */
function planHits(req: PlanRequest, tl: Timeline, clips: Clip[], cuts: number[]): Draft['hits'] {
  const e = cuts[cuts.length - 1];
  const focusOf = (c: Clip) => (req.photos ?? []).find((p) => p.id === c.photo_id)?.focus;
  const wants: { beat: number; reason: string; pulse: number; flash: number }[] = [];
  const drop = (b: number, pulse: number, flash: number) => wants.push({ beat: b, reason: 'drop', pulse, flash });
  const emphasize = req.emphasize_drops !== false;
  const dropBeats = emphasize ? [...tl.drops.keys()].filter((b) => b > tl.s && b < e).sort((x, y) => x - y) : [];
  for (const b of dropBeats) drop(b, req.style === 'calm' ? 0.5 : req.style === 'punchy' ? 0.8 : 0.9, req.style === 'hype' ? MAX_FLASH : 0);
  const taken = new Set(dropBeats);
  if (req.style === 'punchy') for (const b of cuts.slice(1, -1)) if (tl.down[b] && !taken.has(b)) wants.push({ beat: b, reason: 'downbeat', pulse: 0.6, flash: 0 });
  if (req.style === 'hype') {
    for (let b = tl.s; b < e; b++) if (!taken.has(b) && tl.str[b] >= tl.strongAt && tl.t[b] >= 0) wants.push({ beat: b, reason: 'strong_beat', pulse: 0.5, flash: 0 });
  }
  const perClip = new Map<number, number>();
  const hits: Hit[] = [];
  const lastFlashFrame: number[] = [];
  // Drops first so the per-clip limit never removes them.
  const ordered = [...wants.filter((w) => w.reason === 'drop'), ...wants.filter((w) => w.reason !== 'drop')];
  for (const w of ordered) {
    const frame = msToFrame(tl.t[w.beat]);
    const clip = clips.find((c) => frame >= c.start_frame && frame < c.end_frame);
    if (!clip) continue;
    const frac = (frame - clip.start_frame) / Math.max(1, clip.end_frame - clip.start_frame);
    const used = perClip.get(clip.index) ?? 0;
    const strength = pulseStrength(clip.motion, frac, focusOf(clip), w.pulse);
    if (strength >= 0.05 && used < 3) {
      hits.push({ t_ms: frameToMs(frame), frame, type: 'zoom_pulse', strength, beat_idx: w.beat, reason: w.reason });
      perClip.set(clip.index, used + 1);
    }
    if (w.flash > 0 && (perClip.get(clip.index) ?? 0) < 3 && lastFlashFrame.every((f) => Math.abs(f - frame) >= 15)) {
      hits.push({ t_ms: frameToMs(frame), frame, type: 'flash', strength: w.flash, beat_idx: w.beat, reason: w.reason });
      lastFlashFrame.push(frame);
      perClip.set(clip.index, (perClip.get(clip.index) ?? 0) + 1);
    }
  }
  return hits.sort((x, y) => x.frame - y.frame || (x.type < y.type ? -1 : 1));
}
