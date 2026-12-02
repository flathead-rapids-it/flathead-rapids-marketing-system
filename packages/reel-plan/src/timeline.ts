// Turns the grid into Reel-time beats plus the lookups the planner and the checker share.
import { requestSchema } from './schemas.js';
import { validate } from './validate.js';
import type { PlanRequest } from './types.js';

export class PlanInputError extends Error {
  constructor(public problems: string[]) {
    super(`Invalid reel plan input: ${problems.slice(0, 3).join('; ')}`);
  }
}

export interface Timeline {
  /** Beat time in Reel time (file time minus audio offset). Can be negative before the Reel starts. */
  t: number[];
  n: number;
  beatLen: number;
  bpb: number;
  down: boolean[];
  str: number[];
  /** First beat the Reel can cut on. */
  s: number;
  /** Last beat inside the allowed length. */
  L: number;
  minEndMs: number;
  maxEndMs: number;
  /** The beat is within one beat of a section start (not the first section). */
  secStart: boolean[];
  /** Beat index to strength, for drops of kind "drop". */
  drops: Map<number, number>;
  /** Strength at or above this counts as a strong beat (top quarter). */
  strongAt: number;
  inAvoid: (ms: number) => boolean;
}

const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) / 2)];
};

/** Checks the request against the schema and the rules a schema cannot express. Throws PlanInputError. */
export function assertRequest(req: PlanRequest): void {
  const problems = validate(requestSchema, req);
  if (problems.length) throw new PlanInputError(problems);
  const bad = (m: string) => problems.push(m);
  const g = req.grid;
  const n = g.beats_ms.length;
  if (g.strength.length !== n) bad('grid.strength must have one value per beat');
  for (let i = 1; i < n; i++) if (g.beats_ms[i] <= g.beats_ms[i - 1]) { bad('grid.beats_ms must increase'); break; }
  if (g.downbeats.some((d) => d >= n)) bad('grid.downbeats points past the last beat');
  if (g.drops.some((d) => d.beat_idx >= n)) bad('grid.drops points past the last beat');
  if (g.first_stable_beat_idx >= n) bad('grid.first_stable_beat_idx points past the last beat');
  const len = req.length ?? {};
  if (len.min_ms !== undefined && len.max_ms !== undefined && len.min_ms > len.max_ms) bad('length.min_ms is above length.max_ms');
  for (const r of [...(req.avoid_ranges_ms ?? []), ...(req.video?.avoid_src_ranges_ms ?? [])]) if (r[0] > r[1]) bad('an avoid range starts after it ends');
  if (req.kind === 'slideshow') {
    const ids = (req.photos ?? []).map((p) => p.id);
    if (!ids.length) bad('a slideshow needs 1 to 12 photos');
    if (new Set(ids).size !== ids.length) bad('photo ids must be unique');
    if (req.video) bad('a slideshow takes no video');
    for (const p of req.pins ?? []) if (!ids.includes(p.photo_id)) bad(`pin for unknown photo ${p.photo_id}`);
  } else {
    if (!req.video) bad('a video Reel needs the video field');
    if (req.photos?.length) bad('a video Reel takes no photos');
  }
  if (problems.length) throw new PlanInputError(problems);
}

export function buildTimeline(req: PlanRequest): Timeline {
  const g = req.grid;
  const offset = req.audio_offset_ms ?? 0;
  const t = g.beats_ms.map((ms) => ms - offset);
  const n = t.length;
  const beatLen = median(t.slice(1).map((v, i) => v - t[i]));
  const len = req.length ?? {};
  const minEndMs = Math.max(3000, len.min_ms ?? 3000);
  const maxEndMs = Math.min(90_000, len.max_ms ?? 90_000, g.analyzed_to_ms - offset);

  let s = t.findIndex((v) => v >= 0);
  if (s < 0) s = n;
  // A long loose intro: the first photo holds until the first stable beat.
  if (g.first_stable_beat_idx < n && t[g.first_stable_beat_idx] > 1500) s = Math.max(s, g.first_stable_beat_idx);
  let L = -1;
  for (let i = 0; i < n; i++) if (t[i] <= maxEndMs) L = i;

  const down = Array<boolean>(n).fill(false);
  for (const d of g.downbeats) down[d] = true;
  const secStart = Array<boolean>(n).fill(false);
  g.sections.forEach((sec, k) => {
    if (k === 0) return;
    const at = sec.start_ms - offset;
    for (let i = 0; i < n; i++) if (Math.abs(t[i] - at) < beatLen) secStart[i] = true;
  });
  const drops = new Map<number, number>();
  for (const d of g.drops) if (d.kind === 'drop') drops.set(d.beat_idx, Math.max(drops.get(d.beat_idx) ?? 0, d.strength));
  const usable = g.strength.slice(Math.max(0, s));
  const sorted = [...usable].sort((a, b) => a - b);
  const strongAt = sorted.length ? sorted[Math.floor(0.75 * (sorted.length - 1))] : 100;
  const avoid = req.avoid_ranges_ms ?? [];
  return {
    t, n, beatLen, bpb: g.beats_per_bar ?? 4, down, str: g.strength, s, L, minEndMs, maxEndMs,
    secStart, drops, strongAt,
    inAvoid: (ms) => avoid.some(([a, b]) => ms >= a && ms <= b),
  };
}

/**
 * Candidate end beats, best first. Rule 4: a downbeat within one bar of the target wins over a closer plain beat.
 * Ties go to the earlier beat.
 */
export function endCandidates(tl: Timeline, targetMs: number, loMs: number, hiMs: number, minIdx: number): number[] {
  const out: { i: number; key: number; dist: number }[] = [];
  for (let i = Math.max(tl.s + 1, minIdx); i <= tl.L; i++) {
    if (tl.t[i] < loMs || tl.t[i] > hiMs) continue;
    const dist = Math.abs(tl.t[i] - targetMs);
    out.push({ i, dist, key: tl.down[i] && dist <= tl.beatLen * tl.bpb ? 0 : 1 });
  }
  return out.sort((a, b) => a.key - b.key || a.dist - b.dist || a.i - b.i).map((c) => c.i);
}
