// The master's overlays and logo on a video variant (H3): text, stamps, logos and frames are drawn on the 9:16 file, on clip and photo
// videos and on reframed sizes, with the same PNG path the Reel renderer uses. The same master therefore shows the same words at every size.
// The overlays are placed for the 9:16 picture; layoutOverlays moves them into the slot's own safe box. When the file is cut shorter than
// the master, overlayTimes ends or drops the ones that no longer fit.
import type { Box, SlotSpec } from '@frys/ad-specs';
import { layoutOverlays, safeBoxPx } from '../reel-canvas.js';
import type { CanvasSpec } from '../reel-args.js';
import { checkOverlays } from '../reel-overlays-check.js';
import { prepareOverlays, type PreparedOverlay } from '../reel-overlays.js';
import { loadLogo } from '../reel-render.js';
import { JobError, type RenderDeps } from './common.js';
import { overlayTimes } from './video-reframe/fit.js';

/** Where overlays may sit: the slot's own safe zones (all must hold, so the smallest overlap), else undefined and the render uses its default inset. */
export function slotSafeBox(slot: SlotSpec): CanvasSpec['safe'] | undefined {
  const zones = slot.safe_zones.map((z) => z.box);
  if (!zones.length) return undefined;
  const x1 = Math.max(...zones.map((b) => b.x));
  const y1 = Math.max(...zones.map((b) => b.y));
  const x2 = Math.min(...zones.map((b) => b.x + b.w));
  const y2 = Math.min(...zones.map((b) => b.y + b.h));
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : undefined;
}

export interface Placed {
  /** PNGs and times for ffmpeg. */
  files: PreparedOverlay[];
  /** Where each non-frame overlay was drawn, as fractions of the slot's frame (for the overlay_in_safe check). */
  boxes: Box[];
}

/**
 * Draws the master's overlays for this slot into `dir`. `keepMs` is the length of the file when it is cut shorter than the master.
 * Throws JobError when the stored overlays are not drawable (a retry cannot fix that).
 */
export async function placeOverlays(d: RenderDeps, master: any, slot: SlotSpec, dir: string, keepMs?: number): Promise<Placed> {
  const checked = checkOverlays(master.overlays ?? [], Number.MAX_SAFE_INTEGER);
  if (!checked.ok) throw new JobError(`The overlays of this creative cannot be drawn: ${checked.message}`);
  const list = keepMs === undefined ? checked.value : overlayTimes(checked.value, keepMs).kept;
  if (!list.length) return { files: [], boxes: [] };
  const safe = slotSafeBox(slot);
  const canvas: CanvasSpec = { w: slot.size.w, h: slot.size.h, ...(safe ? { safe } : {}) };
  const laid = layoutOverlays(list, canvas);
  const files = await prepareOverlays(laid, dir, (id) => loadLogo(d, id), { w: canvas.w, h: canvas.h }, safeBoxPx(canvas));
  const boxes = files.flatMap((f, i): Box[] => (laid[i].kind === 'frame' ? [] : [{ x: f.x / canvas.w, y: f.y / canvas.h, w: (f.w ?? 0) / canvas.w, h: (f.h ?? 0) / canvas.h }]));
  return { files, boxes };
}
