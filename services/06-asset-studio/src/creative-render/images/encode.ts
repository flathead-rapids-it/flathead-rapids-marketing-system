// Makes the file: crop, resize, and the size-cap loop. sharp only; no S3, no database.
// Photos are JPEG (sRGB, no metadata, so no GPS). Logos are PNG, and a logo over its cap loses colours (palette) before it loses pixels.
import sharp from 'sharp';
import type { Box } from '../../crop.js';

export interface EncodeInput {
  src: Buffer;
  crop: Box;
  out: { w: number; h: number };
  /** Byte cap of the slot (the bytes rule's max). Undefined = one pass. */
  maxBytes?: number;
  /** The smallest size the slot accepts. The loop never shrinks below it. */
  floor?: { w: number; h: number };
}

export interface Encoded {
  data: Buffer;
  ext: 'jpg' | 'png';
  width: number;
  height: number;
  /** What the loop did, e.g. 'q80' or 'palette 64 colours, 0.85x'. For the row's checks. */
  how: string;
  /** False when even the smallest try was over the cap (the bytes check will then fail). */
  underCap: boolean;
}

const JPEG_QUALITY = [90, 85, 80, 75, 70, 65, 60, 55, 50];
const PALETTE_COLOURS = [256, 128, 64, 32, 16, 8];
const SHRINK = 0.85;
const MAX_SHRINKS = 6;

type Fmt = (p: sharp.Sharp) => sharp.Sharp;

async function render(i: EncodeInput, w: number, h: number, logo: boolean, fmt: Fmt): Promise<Buffer> {
  let p = sharp(i.src).rotate().extract({ left: i.crop.x, top: i.crop.y, width: i.crop.w, height: i.crop.h });
  // 'fill': the window already has the slot's shape (within a pixel), so there is no crop left to do here. A logo is never cut: it is fitted.
  p = logo ? p.resize(w, h, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }) : p.resize(w, h, { fit: 'fill' }).flatten({ background: '#ffffff' });
  return fmt(p.toColourspace('srgb')).toBuffer();
}

/** One ladder: try each setting at the current size; when none fits, shrink 15% (never under the floor) and try again. */
async function ladder(i: EncodeInput, logo: boolean, ext: 'jpg' | 'png', steps: { label: string; fmt: Fmt }[]): Promise<Encoded> {
  let { w, h } = i.out;
  let last: Encoded | null = null;
  for (let shrink = 0; shrink <= MAX_SHRINKS; shrink++) {
    for (const s of steps) {
      const data = await render(i, w, h, logo, s.fmt);
      last = { data, ext, width: w, height: h, how: shrink ? `${s.label}, ${w}x${h}` : s.label, underCap: i.maxBytes === undefined || data.length <= i.maxBytes };
      if (last.underCap) return last;
    }
    const nw = Math.round(w * SHRINK);
    const nh = Math.round(h * SHRINK);
    if (nw < (i.floor?.w ?? 1) || nh < (i.floor?.h ?? 1) || nw < 1 || nh < 1) break;
    w = nw;
    h = nh;
  }
  return last!;
}

export function encodePhoto(i: EncodeInput): Promise<Encoded> {
  const qs = i.maxBytes === undefined ? [90] : JPEG_QUALITY;
  return ladder(i, false, 'jpg', qs.map((q) => ({ label: `q${q}`, fmt: (p: sharp.Sharp) => p.jpeg({ quality: q, chromaSubsampling: '4:2:0' }) })));
}

export function encodeLogo(i: EncodeInput): Promise<Encoded> {
  const steps: { label: string; fmt: Fmt }[] = [{ label: 'png', fmt: (p) => p.png({ compressionLevel: 9, effort: 7 }) }];
  if (i.maxBytes !== undefined) for (const c of PALETTE_COLOURS) steps.push({ label: `palette ${c} colours`, fmt: (p) => p.png({ palette: true, colours: c, effort: 7, compressionLevel: 9 }) });
  return ladder(i, true, 'png', steps);
}
