// Photo picker: filter, score, pick greedily with set rules, then order. Pure code: no I/O, no clock, no Math.random. Variety comes only from the optional `seed` number and `avoid` list.
// The same input always gives the same output. It never returns a face id, a name or a thumbnail (plan R2).
import { MOODS, PICK_RULES as R, TAGS, type Mood, type ShotType } from './moods.js';

export interface PickCandidate {
  id: string;
  /** Epoch ms from EXIF. Null when the file has none. */
  captured_at?: number | null;
  /** Upload batch (session) id, used when captured_at is missing. */
  batch?: string | null;
  tags: string[];
  /** Live face ids (after merges), one per face found in the photo. Read only to count and spread. */
  faces: string[];
  /** Widest face as a fraction of image width. 0 when no face. */
  max_face_w: number;
  /** False when the photo has no face scan row. Unscanned photos are dropped (plan R4). */
  scanned: boolean;
  width: number;
  height: number;
  sharpness: number;
  /** Mean luma and contrast, 0..1. */
  luma: number;
  contrast: number;
  /** Hue histogram (any number of bins, not normalised). */
  hue_hist?: number[] | null;
  /** 64-bit dHash as a decimal string (signed or unsigned). */
  phash: string;
  rating?: number | null;
  flag?: string | null;
}

export interface PickRequest {
  mood: Mood;
  count: number;
  candidates: PickCandidate[];
  /** Start from this photo instead of the best scored one. */
  seed_id?: string;
  /** Integer. With it, each choice is a weighted draw among photos scoring within `varietyBand` of the best, so other seeds give other sets.
   *  The same seed gives the same set. Without it the pick is strict top score (old behaviour). */
  seed?: number;
  /** Photo ids shown recently. Each loses `avoidPenalty` points, so the next set moves on. A soft rule: they can still come back when the pool is small. */
  avoid?: string[];
}

export interface PickedPhoto {
  id: string;
  role: 'hero' | 'normal';
  score: number;
  shot: ShotType;
  /** Plain words for people. No face ids, no links. */
  reasons: string[];
}

export interface PickResult {
  mood: Mood;
  picks: PickedPhoto[];
  /** How many candidates each hard filter removed. */
  dropped: Record<string, number>;
  warnings: string[];
}

const has = (tags: string[], list: readonly string[]): boolean => tags.some((t) => list.includes(t.toLowerCase()));
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export function shotType(c: PickCandidate): ShotType {
  if (has(c.tags, TAGS.action)) return 'action';
  if (c.faces.length >= 3 || has(c.tags, TAGS.group)) return 'group';
  if (has(c.tags, TAGS.smile)) return 'smile';
  if ((c.faces.length >= 1 && c.faces.length <= 2 && c.max_face_w >= R.closeFaceWidth) || has(c.tags, TAGS.portrait)) return 'close';
  return 'other';
}

function hamming(a: string, b: string): number {
  let x = BigInt.asUintN(64, BigInt(a)) ^ BigInt.asUintN(64, BigInt(b));
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

function norm(h: number[]): number[] {
  const s = h.reduce((a, b) => a + b, 0);
  return s > 0 ? h.map((v) => v / s) : h.map(() => 0);
}

function overlap(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += Math.min(a[i], b[i]);
  return s;
}

/** mulberry32: a tiny seeded generator, 0 <= x < 1. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hard filters. Returns what is left, in id order, and a count per reason. */
function filter(cands: PickCandidate[]): { kept: PickCandidate[]; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  const drop = (k: string) => (dropped[k] = (dropped[k] ?? 0) + 1);
  const kept: PickCandidate[] = [];
  const seen = new Set<string>();
  for (const c of [...cands].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    if (!c.scanned) drop('not_scanned');
    else if (Math.min(c.width, c.height) < R.minShortSide) drop('too_small');
    else if (c.sharpness < R.minSharpness) drop('blurry');
    else kept.push(c);
  }
  return { kept, dropped };
}

interface Ctx {
  mood: Mood;
  seed: PickCandidate | null;
  chosen: PickCandidate[];
  hist: number[] | null;
}

function inWindow(c: PickCandidate, seed: PickCandidate): boolean {
  if (c.captured_at != null && seed.captured_at != null) return Math.abs(c.captured_at - seed.captured_at) <= R.eventWindowMs;
  return c.batch != null && c.batch === seed.batch;
}

/** Score 0..~110 and the reasons. Set-level terms (face spread, mix) are added by the caller. */
function baseScore(c: PickCandidate, ctx: Ctx): { score: number; reasons: string[] } {
  const m = MOODS[ctx.mood];
  const w = m.w;
  const reasons: string[] = [];
  const t = c.tags;
  const quality = 0.5 * clamp01(c.sharpness / R.fullSharpness) + 0.5 * clamp01(Math.max(c.width, c.height) / 1920);
  const action = has(t, TAGS.action) ? 1 : has(t, TAGS.actionWeak) ? 0.5 : 0;
  const smile = has(t, TAGS.smile) ? 1 : 0;
  const close = (c.faces.length >= 1 && c.faces.length <= 2 && c.max_face_w >= R.closeFaceWidth) || has(t, TAGS.portrait) ? 1 : 0;
  const group = c.faces.length >= 3 || has(t, TAGS.group) ? 1 : 0;
  const light = clamp01(1 - (Math.abs(c.luma - m.luma) + Math.abs(c.contrast - m.contrast)) * 1.5);
  const hist = c.hue_hist && c.hue_hist.length ? norm(c.hue_hist) : null;
  const color = hist && ctx.hist ? overlap(hist, ctx.hist) : 0.5;
  const aspect = c.height > 0 ? c.width / c.height : 1;
  const shape = clamp01(1 - Math.max(0, aspect - 0.8));
  let event = 0;
  if (ctx.seed) event = c.id === ctx.seed.id ? 1 : c.captured_at != null && ctx.seed.captured_at != null ? (inWindow(c, ctx.seed) ? 1 : 0) : inWindow(c, ctx.seed) ? 0.5 : 0;
  let score =
    w.quality * quality + w.action * action + w.smile * smile + w.close * close + w.group * group +
    w.light * light + w.color * color + w.shape * shape + w.event * event;
  if (quality >= 0.8) reasons.push('sharp and big enough');
  if (action) reasons.push('action shot');
  if (smile) reasons.push('smiling');
  if (close) reasons.push('close-up');
  if (group) reasons.push('group');
  if (light >= 0.7) reasons.push(`light fits ${ctx.mood}`);
  if (shape >= 0.9) reasons.push('fits the tall frame');
  if (event === 1 && ctx.seed && c.id !== ctx.seed.id) reasons.push('same event');
  if ((c.rating ?? 0) >= 4 && c.flag === 'pick') {
    score += R.handBonus;
    reasons.push('hand picked');
  }
  return { score, reasons };
}

function faceCounts(set: PickCandidate[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of set) for (const f of new Set(c.faces)) m.set(f, (m.get(f) ?? 0) + 1);
  return m;
}

function sharesFace(a: PickCandidate, b: PickCandidate): boolean {
  return a.faces.some((f) => b.faces.includes(f));
}

function sumHist(set: PickCandidate[]): number[] | null {
  const hs = set.filter((c) => c.hue_hist && c.hue_hist.length).map((c) => norm(c.hue_hist as number[]));
  if (!hs.length) return null;
  const out = hs[0].map(() => 0);
  for (const h of hs) h.forEach((v, i) => (out[i] += v / hs.length));
  return out;
}

export function pick(req: PickRequest): PickResult {
  const warnings: string[] = [];
  const n = Math.max(0, Math.floor(req.count));
  const { kept, dropped } = filter(req.candidates);
  const recipe = MOODS[req.mood];
  const distinctFaces = new Set(kept.flatMap((c) => c.faces)).size;
  const cap = R.faceCap + (distinctFaces < R.fewFacesPool ? 1 : 0);
  const target = (t: ShotType): number => Math.round((recipe.mix[t] ?? 0) * n);
  const maxOut = Math.floor(n * (1 - R.eventShare));

  const ctx: Ctx = { mood: req.mood, seed: null, chosen: [], hist: null };
  const reasonsOf = new Map<string, string[]>();
  const scoreOf = new Map<string, number>();
  const chosen: PickCandidate[] = [];
  const typeCount: Record<string, number> = {};
  let outside = 0;
  const pool = new Set(kept);
  const rand = req.seed === undefined || !Number.isFinite(req.seed) ? null : rng(Math.floor(req.seed));
  const avoid = new Set(req.avoid ?? []);
  const adj = (c: PickCandidate): number => (avoid.has(c.id) ? -R.avoidPenalty : 0);
  /** Strict best, or (with a seed) a weighted draw among entries within the band of the best. Ties break by id. */
  const choose = <T extends { c: PickCandidate; sel: number }>(list: T[]): T | null => {
    if (!list.length) return null;
    const top = list.reduce((m, x) => (x.sel > m ? x.sel : m), -Infinity);
    if (!rand) return list.reduce((b, x) => (x.sel > b.sel || (x.sel === b.sel && x.c.id < b.c.id) ? x : b));
    const low = top - R.varietyBand;
    const near = list.filter((x) => x.sel >= low).sort((a, b) => (a.c.id < b.c.id ? -1 : 1));
    const w = near.map((x) => x.sel - low + 1);
    let r = rand() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < near.length; i++) {
      r -= w[i];
      if (r < 0) return near[i];
    }
    return near[near.length - 1];
  };

  // Seed: the asked photo, or the best scored one.
  let seed: PickCandidate | undefined = req.seed_id ? kept.find((c) => c.id === req.seed_id) : undefined;
  if (req.seed_id && !seed) warnings.push('seed photo was filtered out; started from the best photo');
  if (!seed) {
    seed = choose(kept.map((c) => ({ c, sel: baseScore(c, ctx).score + adj(c) })))?.c;
  }

  while (n > 0 && chosen.length < n && pool.size) {
    ctx.hist = sumHist(chosen);
    const counts = faceCounts(chosen);
    const options: { c: PickCandidate; score: number; sel: number; reasons: string[] }[] = [];
    for (const c of pool) {
      if (c.faces.some((f) => (counts.get(f) ?? 0) >= cap)) continue;
      if (chosen.some((p) => hamming(p.phash, c.phash) <= R.dupDistance)) continue;
      if (ctx.seed && !inWindow(c, ctx.seed) && c.id !== ctx.seed.id && outside >= maxOut) continue;
      if (!chosen.length && seed && c.id !== seed.id) continue;
      const b = baseScore(c, ctx);
      let score = b.score;
      const reasons = [...b.reasons];
      if (chosen.length && c.faces.length && c.faces.every((f) => !counts.has(f))) {
        score += R.newFaceBonus;
        reasons.push('new face for the set');
      }
      const st = shotType(c);
      if ((typeCount[st] ?? 0) >= target(st) + 1) score -= R.mixPenalty;
      options.push({ c, score, sel: score + adj(c), reasons });
    }
    const best = choose(options);
    if (!best) break;
    if (!ctx.seed) ctx.seed = best.c;
    else if (!inWindow(best.c, ctx.seed)) outside++;
    chosen.push(best.c);
    pool.delete(best.c);
    const st = shotType(best.c);
    typeCount[st] = (typeCount[st] ?? 0) + 1;
    reasonsOf.set(best.c.id, best.reasons);
    scoreOf.set(best.c.id, Math.round(best.score * 10) / 10);
  }

  if (chosen.length < n) warnings.push(`only ${chosen.length} of ${n} photos passed the rules`);
  if (distinctFaces === 0 && chosen.length) warnings.push('no faces found in the pool, so the face rules did not apply');

  const ordered = order(chosen, req.mood, scoreOf);
  const picks: PickedPhoto[] = ordered.map((c, i) => ({
    id: c.id,
    role: ordered.length > 1 && (i === 0 || i === ordered.length - 1) ? 'hero' : 'normal',
    score: scoreOf.get(c.id) ?? 0,
    shot: shotType(c),
    reasons: reasonsOf.get(c.id) ?? [],
  }));
  return { mood: req.mood, picks, dropped, warnings };
}

/** Opener and closer first, then the middle by mood. Neighbors differ in shot type and face where it can. */
function order(set: PickCandidate[], mood: Mood, score: Map<string, number>): PickCandidate[] {
  if (set.length < 3) return [...set].sort((a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1));
  const byScore = (a: PickCandidate, b: PickCandidate) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1);
  const best = (list: PickCandidate[], pred: (c: PickCandidate) => boolean) => [...list].sort(byScore).find(pred);
  const t = (c: PickCandidate) => shotType(c);
  const opener =
    (mood === 'hype' ? best(set, (c) => t(c) === 'action' || t(c) === 'close') : mood === 'joyful' ? best(set, (c) => t(c) === 'smile') : best(set, (c) => t(c) === 'group')) ??
    [...set].sort(byScore)[0];
  const rest = set.filter((c) => c !== opener);
  const closer = best(rest, (c) => t(c) === 'group') ?? [...rest].sort(byScore)[0];
  const middle = rest.filter((c) => c !== closer);
  let base: PickCandidate[];
  if (mood === 'calm') base = [...middle].sort((a, b) => (a.captured_at ?? Infinity) - (b.captured_at ?? Infinity) || (a.id < b.id ? -1 : 1));
  else if (mood === 'hype') base = [...middle].sort((a, b) => a.luma - b.luma || (a.id < b.id ? -1 : 1));
  else base = [...middle].sort(byScore);

  const ok = (a: PickCandidate, b: PickCandidate) => t(a) !== t(b) && !sharesFace(a, b);
  const okFace = (a: PickCandidate, b: PickCandidate) => !sharesFace(a, b);
  const out: PickCandidate[] = [opener];
  const left = [...base];
  while (left.length) {
    const prev = out[out.length - 1];
    const last = left.length === 1 ? closer : null;
    const fits = (f: (a: PickCandidate, b: PickCandidate) => boolean) => left.findIndex((c) => f(prev, c) && (!last || f(c, last)));
    let i = fits(ok);
    if (i < 0) i = fits(okFace);
    if (i < 0) i = 0;
    out.push(left.splice(i, 1)[0]);
  }
  out.push(closer);
  return out;
}
