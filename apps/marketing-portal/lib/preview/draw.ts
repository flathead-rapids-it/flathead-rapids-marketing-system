// Canvas drawing and the rectangle math behind the Reel stage and the crop editor.
// The frame shape matches `frameAt` in @frys/reel-plan (kept structural so the portal does not import the package).
import { aspectOf, clampRect, moveRect, type Rect } from '../crop';

/** The Reel is 1080x1920. */
export const STORY_AR = aspectOf(1080, 1920);

export interface FrameLayer { photo_id: string; zoom: number; originX: number; originY: number; alpha: number }
export interface Frame { layers: FrameLayer[]; flash: number; /** Video plans: time in the source file, ms. */ source_ms?: number; /** Video plans: playback speed here. */ speed?: number }
/** A decoded photo with its crop already applied (an ImageBitmap or a canvas). */
export type Source = CanvasImageSource & { width: number; height: number };
export type Box = { sx: number; sy: number; sw: number; sh: number };

// ---------- Rect math (tested) ----------

/** The part of a source that covers a destination of the same shape as dst (centred). */
export function coverWindow(srcW: number, srcH: number, dstW: number, dstH: number): Box {
  const k = Math.max(dstW / srcW, dstH / srcH);
  const sw = dstW / k;
  const sh = dstH / k;
  return { sx: (srcW - sw) / 2, sy: (srcH - sh) / 2, sw, sh };
}

/** The source rectangle to draw for a layer: cover the stage, then zoom into the window at (originX, originY). */
export function layerSource(l: Pick<FrameLayer, 'zoom' | 'originX' | 'originY'>, srcW: number, srcH: number, dstW: number, dstH: number): Box {
  const c = coverWindow(srcW, srcH, dstW, dstH);
  return { sx: c.sx + l.originX * c.sw, sy: c.sy + l.originY * c.sh, sw: c.sw / l.zoom, sh: c.sh / l.zoom };
}

/** Dotted frame for the app's UI zones. Margins are fractions of the stage. shortcut: values are common guesses, not verified against Instagram (see H of the design). */
export const SAFE_AREA = { top: 250 / 1920, bottom: 340 / 1920, side: 60 / 1080 };
export function safeAreaBox(w: number, h: number, m = SAFE_AREA): { x: number; y: number; w: number; h: number } {
  return { x: m.side * w, y: m.top * h, w: w - 2 * m.side * w, h: h - (m.top + m.bottom) * h };
}

/**
 * "Show outside the crop": the whole photo drawn dimmed, with the crop window bright in the middle of the stage.
 * `crop` is in photo pixels. The window is `inset` of the stage width. Returns where the photo and the window land on the stage.
 */
export function outsideLayout(natural: { w: number; h: number }, crop: Rect, stageW: number, stageH: number, inset = 0.62) {
  const k = (inset * stageW) / crop.w;
  const win = { x: (stageW - crop.w * k) / 2, y: (stageH - crop.h * k) / 2, w: crop.w * k, h: crop.h * k };
  return { k, win, photo: { x: win.x - crop.x * k, y: win.y - crop.y * k, w: natural.w * k, h: natural.h * k } };
}

/** Photo placement inside a fixed window so that `crop` fills the window: the image box in window-relative px, and px per source px. */
export function cropImageBox(crop: Rect, natural: { w: number; h: number }, winW: number) {
  const k = winW / crop.w;
  return { k, left: -crop.x * k, top: -crop.y * k, width: natural.w * k, height: natural.h * k };
}

/** Drag by (dx, dy) screen px: the picture follows the finger, so the crop window moves the other way. */
export function dragCrop(start: Rect, dxPx: number, dyPx: number, k: number, natural: { w: number; h: number }): Rect {
  return moveRect(start, -dxPx / k, -dyPx / k, natural.w, natural.h);
}

/** Zoom about the crop's centre. factor > 1 zooms in (a smaller window). */
export function zoomCrop(r: Rect, factor: number, natural: { w: number; h: number }, ar = STORY_AR): Rect {
  const w = r.w / factor;
  return clampRect({ x: r.x + (r.w - w) / 2, y: r.y + (r.h - w / ar) / 2, w, h: w / ar }, natural.w, natural.h, ar);
}

/** Zoom level of a crop: 1 = the biggest crop that fits. */
export function zoomOf(r: Rect, natural: { w: number; h: number }, ar = STORY_AR): number {
  const max = Math.floor(Math.min(natural.w, natural.h * ar));
  return max / r.w;
}

/** The crop at an absolute zoom level, centred where the current one is. */
export function cropAtZoom(r: Rect, z: number, natural: { w: number; h: number }, ar = STORY_AR): Rect {
  return zoomCrop(r, z / zoomOf(r, natural, ar), natural, ar);
}

/** Pinch: two fingers' distance now over at the start. The start crop is kept so a long pinch does not drift. */
export const pinchCrop = (start: Rect, ratio: number, natural: { w: number; h: number }, ar = STORY_AR): Rect => zoomCrop(start, ratio, natural, ar);

/** Wheel: deltaY > 0 zooms out. */
export const wheelFactor = (deltaY: number): number => Math.exp(-Math.max(-100, Math.min(100, deltaY)) * 0.0015);

// ---------- Drawing ----------

export interface DrawOptions {
  safeArea?: boolean;
  /** Draw the whole photo dimmed around the crop window (paused frame, selected clip). */
  outside?: { image: Source; natural: { w: number; h: number }; crop: Rect } | null;
}

/** Draws one frame. `photos` maps photo_id to its cropped source. A photo that is not decoded yet leaves its layer black. */
export function drawFrame(ctx: CanvasRenderingContext2D, frame: Frame, photos: Record<string, Source | undefined>, w: number, h: number, opts: DrawOptions = {}): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  let cw = w;
  let ch = h;
  if (opts.outside) {
    const o = opts.outside;
    const lay = outsideLayout(o.natural, o.crop, w, h);
    ctx.globalAlpha = 0.4;
    ctx.drawImage(o.image, lay.photo.x, lay.photo.y, lay.photo.w, lay.photo.h);
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.rect(lay.win.x, lay.win.y, lay.win.w, lay.win.h);
    ctx.clip();
    ctx.translate(lay.win.x, lay.win.y);
    ctx.scale(lay.win.w / w, lay.win.h / h);
  }
  frame.layers.forEach((l, i) => {
    const src = photos[l.photo_id];
    if (!src) return;
    const b = layerSource(l, src.width, src.height, cw, ch);
    ctx.globalAlpha = i === 0 ? 1 : Math.min(1, Math.max(0, l.alpha));
    ctx.drawImage(src, b.sx, b.sy, b.sw, b.sh, 0, 0, cw, ch);
  });
  if (frame.flash > 0) {
    // 'lighter' adds flash * 255 to each channel, close to ffmpeg eq brightness.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(255,255,255,${Math.min(1, frame.flash)})`;
    ctx.fillRect(0, 0, cw, ch);
  }
  ctx.restore();
  if (opts.safeArea) {
    const s = safeAreaBox(w, h);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = Math.max(1, w / 270);
    ctx.strokeRect(s.x, s.y, s.w, s.h);
    ctx.restore();
  }
}

// ---------- Decoding (memory plan, design D5) ----------

/** Stage width in px. 1080 normally, 720 when memory is short. A 1080x1920 RGBA bitmap is about 8 MB; 12 of them about 100 MB. */
export const STAGE_W = { normal: 1080, low: 720 } as const;

/**
 * Loads a photo, applies its crop and returns a bitmap sized for the stage. The original is decoded by an <img> (so EXIF rotation is applied and
 * `crop` is in upright pixels, the same space as the crop editor), drawn once into a small canvas, and then released.
 * Needs the image URL to allow cross-origin reads for createImageBitmap; without that the canvas itself is returned (still drawable).
 * Not run in a browser by the tests: see the PR report.
 */
export async function decodePhoto(url: string, crop: Rect | null, width: number = STAGE_W.normal): Promise<Source> {
  const load = async (cors: boolean) => {
    const i = new Image();
    if (cors) i.crossOrigin = 'anonymous';
    i.decoding = 'async';
    i.src = url;
    await i.decode();
    return i;
  };
  // A link without CORS headers fails with crossOrigin set. Without it the picture still draws on a canvas (the canvas is only marked as read-protected, which the stage never reads back).
  const img = await load(true).catch(() => load(false));
  const r = crop ?? ((): Rect => { const c = coverWindow(img.naturalWidth, img.naturalHeight, 1080, 1920); return { x: c.sx, y: c.sy, w: c.sw, h: c.sh }; })();
  const height = Math.round(width / STORY_AR);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas is not available');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, width, height);
  img.src = '';
  try {
    return await createImageBitmap(canvas);
  } catch {
    return canvas;
  }
}

/** Frees bitmaps (canvases need nothing). */
export function releasePhotos(photos: Record<string, Source | undefined>): void {
  for (const s of Object.values(photos)) if (s && 'close' in s && typeof s.close === 'function') s.close();
}
