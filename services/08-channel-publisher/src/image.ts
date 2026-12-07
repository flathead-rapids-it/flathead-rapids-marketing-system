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

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The image must come from our own library bucket, at the exact storage key Asset Studio gave for the variant (variants/<asset_id>/<preset>.jpg).
 * https only, no credentials or port in the URL, no IP literals. Both S3 host styles are accepted.
 * Returns the reason when refused, or null when the URL is allowed.
 */
export function imageUrlProblem(raw: string, bucket: string | undefined, storageKey: string): string | null {
  if (!bucket) return 'Image host is not configured (AWS_S3_ASSETS_BUCKET)';
  let u: URL;
  try { u = new URL(raw); } catch { return 'Image URL is not valid'; }
  if (u.protocol !== 'https:') return 'Image URL must be https';
  if (u.username || u.password || u.port) return 'Image URL must not contain credentials or a port';
  const host = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return 'Image URL must not be an IP address';
  const b = esc(bucket.toLowerCase());
  const region = '(?:\\.[a-z0-9-]+)?'; // s3.amazonaws.com or s3.<region>.amazonaws.com
  const keyPath = `/${storageKey.toLowerCase()}`;
  const virtual = new RegExp(`^${b}\\.s3${region}\\.amazonaws\\.com$`).test(host);
  const pathStyle = new RegExp(`^s3${region}\\.amazonaws\\.com$`).test(host);
  const path = u.pathname.toLowerCase();
  if (virtual && path === keyPath) return null;
  if (pathStyle && path === `/${bucket.toLowerCase()}${keyPath}`) return null;
  return 'Image URL is not the library image for this variant';
}

/** Downloads the image and returns its size. Never follows a redirect. Throws ImageError when unusable. */
export async function inspectImage(
  fetchFn: FetchFn,
  url: string,
  opts: { bucket: string | undefined; storageKey: string }
): Promise<{ width: number; height: number }> {
  const problem = imageUrlProblem(url, opts.bucket, opts.storageKey);
  if (problem) throw new ImageError(problem);
  let res: Response;
  try {
    res = await fetchFn(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ImageError('Image URL could not be fetched');
  }
  if (res.status >= 300 && res.status < 400) throw new ImageError('Image URL redirects. Redirects are not followed.');
  if (!res.ok) throw new ImageError(`Image URL answered HTTP ${res.status}. It must open without login.`);
  const type = res.headers.get('content-type');
  if (type && !/^image\/jpe?g\b/i.test(type)) throw new ImageError(`Image must be JPEG, got ${type}`);
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_BYTES) throw new ImageError('Image is larger than 20 MB');
  // Read in chunks so a body with no content-length cannot fill memory.
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (!reader) throw new ImageError('Image URL sent no data');
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); throw new ImageError('Image is larger than 20 MB'); }
    chunks.push(value);
  }
  return jpegSize(Buffer.concat(chunks));
}

export function checkInstagramRatio({ width, height }: { width: number; height: number }): void {
  const r = width / height;
  if (r < IG_MIN_RATIO || r > IG_MAX_RATIO) {
    throw new ImageError(
      `Instagram feed photos need a ratio from 4:5 to 1.91:1. This image is ${width}x${height} (${r.toFixed(2)}). Tall 9:16 images are for Reels and Stories, which this system cannot post yet.`
    );
  }
}
