// Per-photo zoom, pan and ease for a Reel (plan motion type 'frames'). Pure functions: no React, no network.
// A framing is the window shown at one moment: its centre (cx, cy, fractions of the photo) and zoom (1 = the whole photo).
// The window keeps the photo's 9:16 shape, so it is 1/zoom wide and 1/zoom tall as a fraction of the photo.
// Types only: the plan engine is loaded on demand (see test/bundle-budget.test.ts), so the face check takes it as an argument.
import type { Ease, Focus, Motion } from '@frys/reel-plan';

export type Framing = { cx: number; cy: number; zoom: number };
export type FramesMove = { from: Framing; to: Framing; ease: Ease };
export type Box = { x: number; y: number; w: number; h: number };

/** Largest zoom the panel offers. The photo is a 1080x1920 picture, so above about 1.5 it starts to look soft. */
export const MAX_ZOOM = 2;
export const SOFT_ZOOM = 1.5;

export const EASES: { id: Ease; label: string }[] = [
  { id: 'linear', label: 'Linear' },
  { id: 'in', label: 'Ease in' },
  { id: 'out', label: 'Ease out' },
  { id: 'in_out', label: 'Ease in-out' },
];
export const DEFAULT_EASE: Ease = 'in_out';

export type Preset = 'still' | 'zoom_in' | 'zoom_out' | 'pan_lr' | 'pan_rl' | 'custom';
export const PRESETS: { id: Exclude<Preset, 'custom'>; label: string }[] = [
  { id: 'still', label: 'Still' },
  { id: 'zoom_in', label: 'Zoom in' },
  { id: 'zoom_out', label: 'Zoom out' },
  { id: 'pan_lr', label: 'Pan left to right' },
  { id: 'pan_rl', label: 'Pan right to left' },
];
export type Strength = 'gentle' | 'normal' | 'strong';
export const STRENGTHS: { id: Strength; label: string; extra: number }[] = [
  { id: 'gentle', label: 'Gentle (4%)', extra: 0.04 },
  { id: 'normal', label: 'Normal (8%)', extra: 0.08 },
  { id: 'strong', label: 'Strong (20%)', extra: 0.2 },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** Centre and zoom made valid: zoom 1 to MAX_ZOOM, and the window inside the photo. */
export function clampFraming(f: Framing): Framing {
  const zoom = clamp(f.zoom, 1, MAX_ZOOM);
  const half = 0.5 / zoom;
  return { cx: r4(clamp(f.cx, half, 1 - half)), cy: r4(clamp(f.cy, half, 1 - half)), zoom: r4(zoom) };
}

export const boxOf = (f: Framing): Box => ({ x: f.cx - 0.5 / f.zoom, y: f.cy - 0.5 / f.zoom, w: 1 / f.zoom, h: 1 / f.zoom });

/** Move the window by (dx, dy) as fractions of the photo. */
export const moveFraming = (f: Framing, dx: number, dy: number): Framing => clampFraming({ ...f, cx: f.cx + dx, cy: f.cy + dy });

/** Set the zoom and keep the window centre where it is (clamped back inside the photo). */
export const zoomFraming = (f: Framing, zoom: number): Framing => clampFraming({ ...f, zoom });

const WHOLE: Framing = { cx: 0.5, cy: 0.5, zoom: 1 };

/** The move a preset makes at a strength. Pans keep the zoom and slide the window from one edge to the other. */
export function presetMove(p: Exclude<Preset, 'custom'>, strength: Strength = 'normal', ease: Ease = DEFAULT_EASE): FramesMove {
  const z = 1 + (STRENGTHS.find((s) => s.id === strength)?.extra ?? 0.08);
  const half = 0.5 / z;
  switch (p) {
    case 'zoom_in': return { from: WHOLE, to: clampFraming({ cx: 0.5, cy: 0.5, zoom: z }), ease };
    case 'zoom_out': return { from: clampFraming({ cx: 0.5, cy: 0.5, zoom: z }), to: WHOLE, ease };
    case 'pan_lr': return { from: clampFraming({ cx: half, cy: 0.5, zoom: z }), to: clampFraming({ cx: 1 - half, cy: 0.5, zoom: z }), ease };
    case 'pan_rl': return { from: clampFraming({ cx: 1 - half, cy: 0.5, zoom: z }), to: clampFraming({ cx: half, cy: 0.5, zoom: z }), ease };
    default: return { from: WHOLE, to: WHOLE, ease };
  }
}

const same = (a: Framing, b: Framing) => Math.abs(a.cx - b.cx) < 0.001 && Math.abs(a.cy - b.cy) < 0.001 && Math.abs(a.zoom - b.zoom) < 0.001;

/** Which preset (at which strength) a move is, or 'custom'. Ease is ignored. */
export function presetOf(m: FramesMove): { preset: Preset; strength: Strength | null } {
  for (const s of STRENGTHS) {
    for (const p of PRESETS) {
      const t = presetMove(p.id, s.id);
      if (same(t.from, m.from) && same(t.to, m.to)) return { preset: p.id, strength: p.id === 'still' ? null : s.id };
    }
  }
  return { preset: 'custom', strength: null };
}

export const isStill = (m: FramesMove) => same(m.from, m.to) && m.from.zoom <= 1.0005;

export const swapMove = (m: FramesMove): FramesMove => ({ ...m, from: m.to, to: m.from });

/** Moves that differ from the Reel-wide motion only matter when someone set them; a clean copy of each, for photos in this Reel. */
export function framesToSend(photoIds: string[], frames: Record<string, FramesMove>): Record<string, FramesMove> {
  const out: Record<string, FramesMove> = {};
  for (const id of new Set(photoIds)) {
    const m = frames[id];
    if (!m) continue;
    const from = clampFraming(m.from);
    const to = clampFraming(m.to);
    out[id] = { from, to, ease: m.ease };
  }
  return out;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function parseFraming(v: unknown): Framing | null {
  const o = v as Record<string, unknown> | null;
  return o && typeof o === 'object' && isNum(o.cx) && isNum(o.cy) && isNum(o.zoom) ? clampFraming({ cx: o.cx, cy: o.cy, zoom: o.zoom }) : null;
}
/** A saved framing move (from a Reel's spec or plan), or null when it cannot be read. */
export function parseFramesMove(v: unknown): FramesMove | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const from = parseFraming(o.from);
  const to = parseFraming(o.to);
  const ease = EASES.find((e) => e.id === o.ease)?.id ?? DEFAULT_EASE;
  return from && to ? { from, to, ease } : null;
}

/** Plan motion for a clip. */
export const planFrames = (m: FramesMove) => ({ type: 'frames' as const, from: m.from, to: m.to, ease: m.ease });

/** A copy of a beat body whose clips use each photo's own move. Photos without one keep the plan's motion. */
export function withFrames<B extends { plan: object }>(body: B, frames: Record<string, FramesMove>): B {
  if (!Object.keys(frames).length) return body;
  const plan = body.plan as { clips?: { photo_id: string | null; motion: unknown }[] };
  if (!Array.isArray(plan.clips)) return body;
  return { ...body, plan: { ...plan, clips: plan.clips.map((c) => (c.photo_id && frames[c.photo_id] ? { ...c, motion: planFrames(frames[c.photo_id]) } : c)) } };
}

// ---- face guard ----
export type FaceBox = { left: number; top: number; width: number; height: number };

/**
 * The faces of a photo as one box in the Reel picture (fractions of the 9:16 photo), or null when there are none.
 * `faces` are fractions of the upright original; `natural` is the original's size and `story` the Story crop, both in pixels.
 */
export function focusFromFaces(faces: FaceBox[], natural: { w: number; h: number }, story: Box): Focus | null {
  if (!faces.length || !(story.w > 0) || !(story.h > 0)) return null;
  const x0 = Math.min(...faces.map((f) => f.left)) * natural.w;
  const y0 = Math.min(...faces.map((f) => f.top)) * natural.h;
  const x1 = Math.max(...faces.map((f) => f.left + f.width)) * natural.w;
  const y1 = Math.max(...faces.map((f) => f.top + f.height)) * natural.h;
  const x = clamp((x0 - story.x) / story.w, 0, 1);
  const y = clamp((y0 - story.y) / story.h, 0, 1);
  const w = clamp((x1 - story.x) / story.w, 0, 1) - x;
  const h = clamp((y1 - story.y) / story.h, 0, 1) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 'ok' when both ends keep the face in frame, 'risk' when one end would not, 'unknown' when the faces are not known. */
export function faceGuard(m: FramesMove, focus: Focus | null | undefined, safe?: (m: Motion, focus: Focus) => boolean): 'ok' | 'risk' | 'unknown' {
  if (focus === undefined || !safe) return 'unknown';
  if (focus === null) return 'ok';
  return safe(planFrames(m), focus) ? 'ok' : 'risk';
}

/** The Reel-wide motion choice as a move (Pan: the render clamps the window to the photo, so its centre runs 0.463 to 0.537), so a photo that follows it can be shown and edited from there. */
export function motionAsMove(m: 'still' | 'zoom_in' | 'zoom_out' | 'pan'): FramesMove {
  if (m === 'zoom_in') return presetMove('zoom_in', 'normal', 'linear');
  if (m === 'zoom_out') return presetMove('zoom_out', 'normal', 'linear');
  if (m === 'pan') return { from: { cx: 0.463, cy: 0.5, zoom: 1.08 }, to: { cx: 0.537, cy: 0.5, zoom: 1.08 }, ease: 'linear' };
  return presetMove('still', 'normal', 'linear');
}
