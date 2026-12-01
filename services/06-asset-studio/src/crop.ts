// Pure crop math. No image library, no AWS. All numbers are pixels of the upright
// (EXIF-rotated) source image.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Preset {
  name: 'facebook_feed' | 'square' | 'ig_portrait' | 'story';
  platform: 'facebook' | 'meta_feed' | 'instagram' | 'meta_story';
  width: number;
  height: number;
}

export const PRESETS: readonly Preset[] = [
  { name: 'facebook_feed', platform: 'facebook', width: 1200, height: 630 },
  { name: 'square', platform: 'meta_feed', width: 1080, height: 1080 },
  { name: 'ig_portrait', platform: 'instagram', width: 1080, height: 1350 },
  { name: 'story', platform: 'meta_story', width: 1080, height: 1920 },
];

/** Where the window centre goes when nothing was detected and we crop vertically: a third from the top, where heads usually are. */
const THIRDS_Y = 0.4;

/** The smallest box holding every box. Null for an empty list. */
export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * The largest window of the target's aspect ratio that fits in the image, placed so the
 * focus box sits inside it when it can, and clamped to the image. With no focus the window
 * is centred across, and placed on the upper third when it is shorter than the image.
 * Always returns whole pixels with w, h >= 1, inside the image.
 */
export function computeCrop(
  imgW: number,
  imgH: number,
  targetW: number,
  targetH: number,
  focus: Box | null
): Box {
  if (![imgW, imgH, targetW, targetH].every((n) => Number.isFinite(n) && n >= 1)) {
    throw new RangeError('sizes must be at least 1');
  }
  const ratio = targetW / targetH;
  let w: number;
  let h: number;
  if (imgW / imgH > ratio) {
    h = imgH;
    w = clamp(Math.round(imgH * ratio), 1, imgW);
  } else {
    w = imgW;
    h = clamp(Math.round(imgW / ratio), 1, imgH);
  }

  const cx = focus ? focus.x + focus.w / 2 : imgW / 2;
  const cy = focus ? focus.y + focus.h / 2 : h < imgH ? imgH * THIRDS_Y : imgH / 2;

  let x = clamp(Math.round(cx - w / 2), 0, imgW - w);
  let y = clamp(Math.round(cy - h / 2), 0, imgH - h);

  // Centring can clip a focus box that would fit. Slide the window just enough to keep it in.
  if (focus && focus.w <= w) x = clamp(x, Math.ceil(focus.x + focus.w - w), Math.floor(focus.x));
  if (focus && focus.h <= h) y = clamp(y, Math.ceil(focus.y + focus.h - h), Math.floor(focus.y));
  x = clamp(x, 0, imgW - w);
  y = clamp(y, 0, imgH - h);
  return { x, y, w, h };
}

/** Smallest manual crop side, in source pixels. The portal uses the same number. */
export const MIN_CROP = 64;

/** Null when a rectangle lies inside the image and has the target's aspect ratio, within 1 pixel of rounding. */
export function validateRect(
  rect: Box,
  imgW: number,
  imgH: number,
  targetW: number,
  targetH: number
): string | null {
  const ints = [rect.x, rect.y, rect.w, rect.h].every(Number.isInteger);
  if (!ints || rect.x < 0 || rect.y < 0 || rect.w < 1 || rect.h < 1) return 'Crop values must be whole numbers, with a positive size';
  if (rect.w < MIN_CROP || rect.h < MIN_CROP) return `Crop is too small: ${rect.w}x${rect.h}. The smallest crop is ${MIN_CROP}x${MIN_CROP} source pixels`;
  if (rect.x + rect.w > imgW || rect.y + rect.h > imgH) return `Crop must stay inside the image (${imgW}x${imgH})`;
  // The saved box must be the preset's shape, give or take the rounding of whole pixels (1 px per side).
  // A looser box would be trimmed silently by the render's cover fit, so it is refused instead.
  const want = targetW / targetH;
  if (Math.abs(rect.h - rect.w / want) > 1 || Math.abs(rect.w - rect.h * want) > 1) return 'Crop shape must match the preset shape (within 1 pixel)';
  return null;
}
