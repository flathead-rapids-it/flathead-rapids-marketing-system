// Browser preview of a slideshow plan: what the picture looks like at output frame n.
// A pure port of the ffmpeg formulas in services/06-asset-studio/src/reel-timeline.ts (clipMotion, beatTimeline, clipHits)
// and reel-hits.ts (pulseExpr, flashExpr). Fades are centred on the cut: pre = ceil(f/2) frames before it.
// Design: .review/reels-ux-redesign.md section D2.
import { PULSE_ZOOM, MAX_FLASH } from './styles.js';
import { easeAt } from './motion.js';
import type { Motion, Plan } from './types.js';
import { buildSteps, videoTimeAt, type Step } from './video-steps.js';

/** photo_id of the one layer of a video plan: the source video. */
export const VIDEO_LAYER = 'video';
const stepCache = new WeakMap<Plan, { beatMs: number; steps: Step[] }>();

/** Same numbers as MAX_HITS_PER_CLIP and FLASH_TAU_FRAMES in the Studio render (reel-hits.ts). */
const MAX_HITS_PER_CLIP = 3;
const FLASH_TAU_FRAMES = 4;
/** The render uses 15 (a beat at 120 BPM) unless the spec gives the beat length. Pass the real one as `beatFrames`. */
const DEFAULT_BEAT_FRAMES = 15;

export interface PreviewLayer {
  photo_id: string;
  /** Zoom, 1 or more. The visible window is 1/zoom of the photo in each direction. */
  zoom: number;
  /** Top-left of the window as a fraction of the photo (0 to 1 - 1/zoom). */
  originX: number;
  originY: number;
  /** Paint layers in order. The first is opaque; a later layer is painted over it with this alpha (the fade progress). */
  alpha: number;
}

export interface PreviewFrame {
  /** One layer, or two during a fade (outgoing first). A video plan has one layer with photo_id VIDEO_LAYER. */
  layers: PreviewLayer[];
  /** Video plans: the time in the source video file to show, in ms, with the speed ramps applied. */
  source_ms?: number;
  /** Video plans: playback speed at this frame (1 outside a ramp). */
  speed?: number;
  /** Brightness added, 0 to 0.25 for one flash. */
  flash: number;
}

export interface PreviewOptions {
  /** Frames in one beat: sets the pulse decay. Studio passes round(beat_ms * 30 / 1000). */
  beatFrames?: number;
  /** Length of one beat in ms. Video plans: sets the size of the constant-speed steps of a ramp (the render uses min(100, beat/8) ms). Default 500. */
  beatMs?: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
export const pulseTau = (beatFrames: number): number => Math.max(2, Math.round(beatFrames / 4));

interface Timed {
  photo_id: string;
  motion: Motion;
  start: number;
  end: number;
  fade: number;
  /** First global frame the clip is on screen (c - pre). */
  offset: number;
  /** Frames the clip is on screen (fade overlaps included). */
  length: number;
}

function timeline(plan: Plan): Timed[] {
  const n = plan.clips.length;
  const fade = plan.clips.map((c, i) => (i > 0 && c.transition_in.type === 'fade' ? Math.round((c.transition_in.ms * plan.fps) / 1000) : 0));
  const pre = fade.map((f) => Math.ceil(f / 2));
  return plan.clips.map((c, i) => {
    const next = i + 1 < n ? plan.clips[i + 1].start_frame : plan.total_frames;
    const post = i + 1 < n ? fade[i + 1] - pre[i + 1] : 0;
    return { photo_id: c.photo_id ?? '', motion: c.motion, start: c.start_frame, end: next, fade: fade[i], offset: c.start_frame - pre[i], length: next - c.start_frame + pre[i] + post };
  });
}

/** Zoom and window origin of a clip at its own frame `on` (0 to length-1), pulses included. Mirrors clipMotion. */
export function motionAt(m: Motion, on: number, length: number, pulse: number): { zoom: number; originX: number; originY: number } {
  const last = Math.max(1, length - 1);
  let z: number;
  let ox: number;
  let oy: number;
  switch (m.type) {
    case 'zoom_in': {
      z = clamp(m.from + ((m.to - m.from) * on) / last + pulse, 1, 10);
      ox = m.anchor.x * (1 - 1 / z);
      oy = m.anchor.y * (1 - 1 / z);
      break;
    }
    case 'pan': {
      z = clamp(m.scale + pulse, 1, 10);
      const cx = m.from.x + ((m.to.x - m.from.x) * on) / last;
      const cy = m.from.y + ((m.to.y - m.from.y) * on) / last;
      ox = clamp(cx - 1 / z / 2, 0, 1 - 1 / z);
      oy = clamp(cy - 1 / z / 2, 0, 1 - 1 / z);
      break;
    }
    case 'frames': {
      const u = easeAt(m.ease, on / last);
      z = clamp(m.from.zoom + (m.to.zoom - m.from.zoom) * u + pulse, 1, 10);
      const cx = m.from.cx + (m.to.cx - m.from.cx) * u;
      const cy = m.from.cy + (m.to.cy - m.from.cy) * u;
      ox = clamp(cx - 1 / z / 2, 0, 1 - 1 / z);
      oy = clamp(cy - 1 / z / 2, 0, 1 - 1 / z);
      break;
    }
    default:
      z = clamp(1 + pulse, 1, 10);
      ox = (1 - 1 / z) / 2;
      oy = ox;
  }
  return { zoom: z, originX: ox, originY: oy };
}

/** Zoom added by the hits of one clip at its local frame `on`. Hits are in clip frames. Mirrors pulseValue. */
function pulseAt(hits: { frame: number; type: string; strength: number }[], on: number, tau: number): number {
  let sum = 0;
  for (const h of hits) if (h.type === 'zoom_pulse' && h.strength > 0 && on >= h.frame) sum += Math.min(1, h.strength) * PULSE_ZOOM * Math.exp(-(on - h.frame) / tau);
  return sum;
}
function flashAt(hits: { frame: number; type: string; strength: number }[], on: number): number {
  let sum = 0;
  for (const h of hits) if (h.type === 'flash' && h.strength > 0 && on >= h.frame) sum += Math.min(MAX_FLASH, h.strength) * Math.exp(-(on - h.frame) / FLASH_TAU_FRAMES);
  return sum;
}

function layerOf(plan: Plan, tl: Timed[], i: number, n: number, tau: number): { layer: Omit<PreviewLayer, 'alpha'>; flash: number } {
  const c = tl[i];
  const on = n - c.offset;
  // The Studio render keeps the first 3 hits (by frame) that fall on a clip, in the clip's own frames. A hit on a cut belongs to the incoming clip.
  const own = plan.hits
    .filter((h) => h.frame >= c.start && h.frame < c.end)
    .map((h) => ({ frame: h.frame - c.offset, type: h.type, strength: h.strength }))
    .sort((a, b) => a.frame - b.frame)
    .slice(0, MAX_HITS_PER_CLIP);
  const m = motionAt(c.motion, on, c.length, pulseAt(own, on, tau));
  return { layer: { photo_id: c.photo_id, ...m }, flash: flashAt(own, on) };
}

/**
 * The picture at output frame `n` of a slideshow plan. Frames outside the Reel are clamped to its first and last frame.
 * Known differences from the file: ffmpeg zoompan rounds the window to whole pixels, and resamples with Lanczos.
 */
export function frameAt(plan: Plan, n: number, opts: PreviewOptions = {}): PreviewFrame {
  if (plan.kind === 'video') return videoFrameAt(plan, n, opts);
  if (plan.kind !== 'slideshow' || plan.clips.length === 0) throw new Error('frameAt needs a slideshow plan with clips');
  const tl = timeline(plan);
  const f = clamp(Math.round(n), 0, Math.max(0, plan.total_frames - 1));
  const tau = pulseTau(opts.beatFrames ?? DEFAULT_BEAT_FRAMES);
  // The clip that has started last. Clips cover [offset, offset + length); a fade into clip i overlaps clip i-1.
  let i = 0;
  while (i + 1 < tl.length && tl[i + 1].offset <= f) i++;
  const inc = layerOf(plan, tl, i, f, tau);
  const p = tl[i].fade > 0 ? (f - tl[i].offset) / tl[i].fade : 1;
  if (i === 0 || p >= 1) return { layers: [{ ...inc.layer, alpha: 1 }], flash: inc.flash };
  const out = layerOf(plan, tl, i - 1, f, tau);
  // Both streams get their own flash before the mix, so the output flash is the mix of the two.
  return { layers: [{ ...out.layer, alpha: 1 }, { ...inc.layer, alpha: p }], flash: out.flash * (1 - p) + inc.flash * p };
}

/**
 * The picture of a video plan at output frame `n`: which source time to show (speed ramps applied, like the render's setpts)
 * and the zoom of the zoom-pulse hits, centred. The crop is not in the plan: the caller places the layer on its crop box.
 * Flash hits are not drawn: the render does not apply them to video.
 */
function videoFrameAt(plan: Plan, n: number, opts: PreviewOptions): PreviewFrame {
  if (!plan.source || plan.total_frames < 1) throw new Error('frameAt needs a video plan with a source');
  const beatMs = opts.beatMs ?? 500;
  let c = stepCache.get(plan);
  if (!c || c.beatMs !== beatMs) {
    c = { beatMs, steps: buildSteps(plan.speed_ramps, plan.total_frames, beatMs) };
    stepCache.set(plan, c);
  }
  const f = clamp(Math.round(n), 0, plan.total_frames - 1);
  const t = videoTimeAt(plan, c.steps, f);
  const tau = pulseTau(opts.beatFrames ?? DEFAULT_BEAT_FRAMES);
  const z = 1 + pulseAt(plan.hits, f, tau);
  const o = (1 - 1 / z) / 2;
  return { layers: [{ photo_id: VIDEO_LAYER, zoom: z, originX: o, originY: o, alpha: 1 }], flash: 0, source_ms: t.sourceMs, speed: t.speed };
}
