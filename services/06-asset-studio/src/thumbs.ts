// Library grid thumbnails: one small upright JPEG per photo at thumbs/<asset_id>.jpg.
// Not a post-image preset: it has its own table (asset_thumbs) so the four-preset check is untouched.
import sharp from 'sharp';
import type { Deps } from './routes/variants.js';
import { putJpeg } from './render.js';

export const THUMB_WIDTH = 400;
export const thumbKey = (assetId: string) => `thumbs/${assetId}.jpg`;

type ThumbDeps = Pick<Deps, 'db' | 's3' | 'bucket'>;

export function renderThumb(original: Buffer): Promise<Buffer> {
  return sharp(original).rotate().resize(THUMB_WIDTH, undefined, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
}

/** Writes the thumbnail and its row. Safe to repeat: same key, row upserted. Throws on failure. */
export async function makeThumb(d: ThumbDeps, assetId: string, original: Buffer): Promise<string> {
  const key = thumbKey(assetId);
  await putJpeg(d.s3, d.bucket, key, await renderThumb(original));
  await d.db.query(
    `INSERT INTO asset_thumbs (asset_id, storage_key) VALUES ($1, $2)
     ON CONFLICT (asset_id) DO UPDATE SET storage_key = EXCLUDED.storage_key`,
    [assetId, key]
  );
  return key;
}

/** Same, but a failure is logged and swallowed: a missing thumbnail must never fail the post-image work. */
export async function tryMakeThumb(d: ThumbDeps, assetId: string, original: Buffer): Promise<void> {
  try {
    await makeThumb(d, assetId, original);
  } catch (err) {
    console.error('studio thumb failed', { assetId, err: String(err) });
  }
}
