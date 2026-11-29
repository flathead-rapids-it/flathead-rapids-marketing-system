// Checks that an image is a JPEG Meta can take, before anything is posted.
import type { FetchFn } from './graph.js';

export class ImageError extends Error {}

const MAX_BYTES = 20 * 1024 * 1024;
// Instagram accepts about 4:5 (portrait) to 1.91:1 (landscape).
export const IG_MIN_RATIO = 0.8;
export const IG_MAX_RATIO = 1.91;

/** Width and height from the first JPEG frame header. shortcut: ignores EXIF rotation. */
export function jpegSize(b: Uint8Array): { width: number; height: number } {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new ImageError('Image is not a JPEG');
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    const isFrame = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (isFrame) {
      const height = (b[i + 5] << 8) | b[i + 6];
      const width = (b[i + 7] << 8) | b[i + 8];
      if (!width || !height) break;
      return { width, height };
    }
    i += 2 + len;
  }
  throw new ImageError('Could not read the JPEG size');
}

/** Downloads the image (https only) and returns its size. Throws ImageError when unusable. */
export async function inspectImage(fetchFn: FetchFn, url: string): Promise<{ width: number; height: number }> {
  if (!/^https:\/\//i.test(url)) throw new ImageError('Image URL must be https');
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ImageError('Image URL could not be fetched');
  }
  if (!res.ok) throw new ImageError(`Image URL answered HTTP ${res.status}. It must open without login.`);
  const type = res.headers.get('content-type');
  if (type && !/^image\/jpe?g\b/i.test(type)) throw new ImageError(`Image must be JPEG, got ${type}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new ImageError('Image is larger than 20 MB');
  return jpegSize(buf);
}

export function checkInstagramRatio({ width, height }: { width: number; height: number }): void {
  const r = width / height;
  if (r < IG_MIN_RATIO || r > IG_MAX_RATIO) {
    throw new ImageError(
      `Instagram needs a ratio from 4:5 to 1.91:1. This image is ${width}x${height} (${r.toFixed(2)}).`
    );
  }
}
