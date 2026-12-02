// Synthetic grids and requests. Fixtures only: no audio, no Meta, no AWS.
import type { BeatGrid, PlanRequest, PhotoInput } from '../src/types';

export interface GridOpts {
  bpm?: number;
  firstMs?: number;
  /** Length of the analyzed part. */
  analyzedMs?: number;
  /** Beats before the first stable one. */
  looseBeats?: number;
  drops?: number[];
  sectionsEveryMs?: number;
  label?: 'good' | 'ok' | 'low';
  /** Spread added to beat times, in ms, from a small repeating pattern (a human-feel drummer). */
  wobble?: boolean;
}

export function makeGrid(o: GridOpts = {}): BeatGrid {
  const bpm = o.bpm ?? 120;
  const gap = 60_000 / bpm;
  const first = o.firstMs ?? 250;
  const analyzed = o.analyzedMs ?? 90_000;
  const beats: number[] = [];
  for (let i = 0; first + i * gap <= analyzed; i++) beats.push(Math.round(first + i * gap + (o.wobble ? ((i * 7) % 5) - 2 : 0)));
  const strength = beats.map((_, i) => (i % 4 === 0 ? 80 : i % 2 === 0 ? 55 : 30 + ((i * 13) % 20)));
  const downbeats = beats.map((_, i) => i).filter((i) => i % 4 === 0);
  const every = o.sectionsEveryMs ?? 16_000;
  const energies = ['low', 'mid', 'high', 'mid'] as const;
  const sections = [];
  for (let k = 0, at = 0; at < analyzed; k++, at += every) sections.push({ start_ms: at, end_ms: Math.min(analyzed, at + every), energy: energies[k % 4], change_strength: k === 0 ? 0 : 60 });
  const dropAt = o.drops ?? [32_000];
  const drops = dropAt
    .map((ms) => beats.findIndex((b) => b >= ms))
    .filter((idx) => idx >= 0)
    .map((idx) => ({ t_ms: beats[idx], beat_idx: idx, kind: 'drop' as const, strength: 85 }));
  return {
    audio_id: '123456789',
    bpm,
    beats_per_bar: 4,
    beats_ms: beats,
    strength,
    downbeats,
    first_stable_beat_idx: o.looseBeats ?? 0,
    analyzed_to_ms: analyzed,
    sections,
    drops,
    confidence: { overall: o.label === 'low' ? 0.4 : 0.86, label: o.label ?? 'good', half_double_risk: false },
  };
}

export const PHOTOS: PhotoInput[] = [
  { id: 'p1', role: 'hero', focus: { x: 0.4, y: 0.3, w: 0.2, h: 0.25, found: 'faces' } },
  { id: 'p2' },
  { id: 'p3', focus: { x: 0.05, y: 0.4, w: 0.2, h: 0.2, found: 'faces' } },
  { id: 'p4', focus: { x: 0.35, y: 0.45, w: 0.3, h: 0.3, found: 'labels' } },
  { id: 'p5' },
  { id: 'p6', role: 'hero', focus: { x: 0.45, y: 0.2, w: 0.1, h: 0.1, found: 'faces' } },
];

export function slideshow(style: PlanRequest['style'], over: Partial<PlanRequest> = {}, grid: BeatGrid = makeGrid()): PlanRequest {
  return { schema: 'reel-plan-request/1', kind: 'slideshow', grid, style, photos: PHOTOS, ...over };
}

export function video(style: PlanRequest['style'], over: Partial<PlanRequest> = {}, grid: BeatGrid = makeGrid()): PlanRequest {
  return {
    schema: 'reel-plan-request/1',
    kind: 'video',
    grid,
    style,
    length: { target_ms: 20_000 },
    video: { duration_ms: 40_000, fps: 60, moments: [{ src_ms: 12_000, kind: 'goal', importance: 3 }], avoid_src_ranges_ms: [[30_000, 30_500]] },
    ...over,
  };
}

/** Small seeded generator (mulberry32). Same seed, same numbers, so a failing case can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
