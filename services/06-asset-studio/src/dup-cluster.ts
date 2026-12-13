// Same picture at another size or quality? Pure rules plus one small image helper (sharp, no AWS).
// Plan: .review/duplicate-images-audit.md section 5.2 and 5.3.
//
// A near duplicate needs THREE agreements, because the look-alike hash alone matches plain scenes (sky, court lines):
//   1. the 64-bit dHash differs in at most DUP_HAMMING bits,
//   2. the shape (aspect ratio, after EXIF rotation) differs by at most ASPECT_TOLERANCE,
//   3. a 64x64 grey copy of each differs by at most DUP_MAX_DIFF grey levels on average (0..255).
// The numbers come from scripts/dup-eval.mjs on the real Library (.review/duplicate-images-eval.md): the hash alone is noisy for re-sized copies (up to 10 bits), the pixel check separates cleanly.
import sharp from 'sharp';

export const DUP_HAMMING = 12;
export const ASPECT_TOLERANCE = 0.02;
export const DUP_MAX_DIFF = 7;
export const SIG_SIDE = 64;

/** Number of different bits between two signed 64-bit decimal strings (the form stored in asset_picker_features.phash). */
export function hamming(a: string, b: string): number {
  let x = BigInt.asUintN(64, BigInt(a) ^ BigInt(b));
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

/** True when the two shapes match within the tolerance. Width and height are as people see them (after EXIF rotation). */
export function sameShape(a: { width: number; height: number }, b: { width: number; height: number }, tol = ASPECT_TOLERANCE): boolean {
  if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) return false;
  const ra = a.width / a.height;
  const rb = b.width / b.height;
  return Math.abs(ra - rb) / Math.max(ra, rb) <= tol;
}

/** 64x64 grey copy of the picture as people see it. The same size for every photo, so copies at any resolution compare. */
export async function greySignature(data: Buffer): Promise<Uint8Array> {
  const raw = await sharp(data).rotate().resize(SIG_SIDE, SIG_SIDE, { fit: 'fill' }).greyscale().raw().toBuffer();
  return new Uint8Array(raw);
}

/** Mean absolute grey difference of two signatures, 0..255. */
export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export interface Look {
  width: number;
  height: number;
  phash: string;
}

/** Cheap checks first (no pixels read). Pairs that pass are worth the pixel check. */
export function isCandidatePair(a: Look, b: Look): boolean {
  return hamming(a.phash, b.phash) <= DUP_HAMMING && sameShape(a, b);
}

export function isNearDuplicate(diff: number): boolean {
  return diff <= DUP_MAX_DIFF;
}

export interface Copy {
  id: string;
  width: number;
  height: number;
  size_bytes: number;
  /** When it was taken, from the file. null when the file does not say (a re-saved copy often loses it). */
  captured_at: Date | string | null;
  created_at: Date | string;
}

const ms = (d: Date | string | null) => (d == null ? null : new Date(d).getTime());

/**
 * The copy to keep. Order (plan 5.3):
 *   1. more pixels, 2. bigger file, 3. less compressed (bytes per pixel), 4. a copy that still has its capture date,
 *   5. uploaded first, 6. smaller id (so the answer never depends on the order of the list).
 * Missing capture date only breaks a tie. It never beats pixel count or file size.
 * Step 3 only differs from step 2 when pixel counts differ, and step 1 has decided that case already; it stays so the rule reads like the plan.
 */
export function pickKeeper(copies: Copy[]): Copy {
  if (!copies.length) throw new Error('No copies');
  const bpp = (c: Copy) => c.size_bytes / Math.max(1, c.width * c.height);
  return [...copies].sort((a, b) => {
    const px = b.width * b.height - a.width * a.height;
    if (px) return px;
    const size = b.size_bytes - a.size_bytes;
    if (size) return size;
    const comp = bpp(b) - bpp(a);
    if (comp) return comp;
    const da = ms(a.captured_at) != null ? 1 : 0;
    const db = ms(b.captured_at) != null ? 1 : 0;
    if (da !== db) return db - da;
    const up = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    if (up) return up;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  })[0];
}

/** Why the keeper won, in words for the Library. Compares it with one loser. */
export function keeperReason(keeper: Copy, loser: Copy): string {
  if (keeper.width * keeper.height !== loser.width * loser.height) {
    return `bigger picture (${keeper.width}x${keeper.height} against ${loser.width}x${loser.height})`;
  }
  if (keeper.size_bytes !== loser.size_bytes) return 'bigger file at the same size (less compressed)';
  if ((ms(keeper.captured_at) != null) !== (ms(loser.captured_at) != null)) return 'still has its date taken';
  return 'uploaded first';
}
