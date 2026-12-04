// Video side of the Reel preview: where the 9:16 crop sits in the source video, and how a hidden <video> follows the song clock.
// Pure, so it is tested without a browser. The element itself is driven by components/ReelVideoStage.tsx.
import { coverWindow, type Frame } from './draw';

export interface CropBox { x: number; y: number; w: number; h: number }

/**
 * Turns the plan's video frame (zoom pulse about the middle, no crop) into a frame that shows the crop box of the source video.
 * `drawFrame` shows the centred 9:16 "cover" window of the source at zoom 1, so the crop is a zoom and an origin on that window.
 * The pulse shrinks the crop box about its own centre.
 */
export function cropFrame(frame: Frame, crop: CropBox, srcW: number, srcH: number): Frame {
  const c = coverWindow(srcW, srcH, 1080, 1920);
  return {
    ...frame,
    layers: frame.layers.map((l) => {
      const w = crop.w / l.zoom;
      const h = crop.h / l.zoom;
      const x = crop.x + (crop.w - w) / 2;
      const y = crop.y + (crop.h - h) / 2;
      return { ...l, zoom: c.sw / w, originX: (x - c.sx) / c.sw, originY: (y - c.sy) / c.sh };
    }),
  };
}

/** A seek that has not finished after this long is not repeated (the browser is still busy with it). */
export const MIN_SEEK_GAP_MS = 400;
/** While playing, the element is left alone until it is this far from where the plan says it should be. */
export const DRIFT_MS = 150;
/** The element's speed range that every browser accepts. The render uses 0.25 to 4. */
export const RATE_MIN = 0.25;
export const RATE_MAX = 4;

export interface SyncInput {
  /** The element's time now, ms. */
  nowMs: number;
  /** Where the plan says the picture is, ms in the source file. */
  targetMs: number;
  /** Speed of the plan at this frame. */
  speed: number;
  playing: boolean;
  /** The element is in the middle of a seek. */
  seeking: boolean;
  /** performance.now() of the last seek we asked for, or null. */
  lastSeekAt: number | null;
  at: number;
}
export interface SyncOutput { seekToMs: number | null; rate: number; play: boolean }

/**
 * What to do with the hidden video for one drawn frame.
 * Playing: the element plays by itself at the plan's speed; it is moved only when it drifts over DRIFT_MS, never during a seek,
 * and not twice within MIN_SEEK_GAP_MS. A seek aims a little ahead (the time the seek takes, at this speed), so the picture lands on time.
 * Paused (scrub, or the first frame): the element is paused and moved to the exact time, one seek at a time.
 */
export function videoSync(i: SyncInput): SyncOutput {
  const rate = Math.min(RATE_MAX, Math.max(RATE_MIN, i.speed));
  const gap = i.lastSeekAt == null ? Infinity : i.at - i.lastSeekAt;
  if (!i.playing) {
    const off = Math.abs(i.nowMs - i.targetMs) > 15;
    return { seekToMs: off && !i.seeking ? i.targetMs : null, rate, play: false };
  }
  const off = Math.abs(i.nowMs - i.targetMs) > DRIFT_MS;
  const may = !i.seeking && gap >= MIN_SEEK_GAP_MS;
  return { seekToMs: off && may ? i.targetMs + 100 * rate : null, rate, play: true };
}

/** A wait is shown only when it has lasted this long (the Reels pages show their Wait notice for anything over 3 s). */
export const SLOW_WAIT_MS = 3000;
