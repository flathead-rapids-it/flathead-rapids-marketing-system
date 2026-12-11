// Image features for the Reel photo picker. Local only (sharp): one small decode per photo, no AWS call besides reading the original.
// No faces and no names here. See .review/plan-reel-photo-picker.md section 2.
import sharp from 'sharp';
import { loadSource } from './render.js';
import type { Deps } from './routes/variants.js';

export const FEATURE_SIDE = 512;
export const HUE_BINS = 12;

export interface PickerFeatures {
  /** Size as people see it (after EXIF rotation). */
  width: number;
  height: number;
  /** Variance of the Laplacian on a 512 px grey copy. Higher = sharper. */
  sharpness: number;
  /** Mean brightness and spread, 0..1. */
  luma: number;
  contrast: number;
  /** Share of coloured pixels per hue bin (12 bins). All zeros for a grey photo. */
  hue_hist: number[];
  /** 64-bit difference hash as a signed decimal string (fits Postgres BIGINT). */
  phash: string;
}

/** Variance of the 4-neighbour Laplacian over the inner pixels. */
export function laplacianVariance(g: Uint8Array, w: number, h: number): number {
  if (w < 3 || h < 3) return 0;
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** dHash: 9x8 grey copy, one bit per "left pixel is brighter than the right one". Signed 64-bit decimal string. */
export function dHashOf(g: Uint8Array): string {
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (g[y * 9 + x] > g[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return BigInt.asIntN(64, bits).toString();
}

function hueBin(r: number, g: number, b: number): number {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (mx < 40 || d / mx < 0.2) return -1; // too dark or too grey to have a colour
  let h: number;
  if (mx === r) h = ((g - b) / d + 6) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return Math.min(HUE_BINS - 1, Math.floor((h / 6) * HUE_BINS));
}

export async function computeFeatures(data: Buffer, width: number, height: number): Promise<PickerFeatures> {
  const base = () => sharp(data).rotate();
  const grey = await base().resize(FEATURE_SIDE, FEATURE_SIDE, { fit: 'inside', withoutEnlargement: true }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const g = new Uint8Array(grey.data);
  const sharpness = laplacianVariance(g, grey.info.width, grey.info.height);
  let sum = 0;
  for (const v of g) sum += v;
  const mean = sum / g.length;
  let sq = 0;
  for (const v of g) sq += (v - mean) * (v - mean);
  const std = Math.sqrt(sq / g.length);

  const tiny = await base().resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer();
  const phash = dHashOf(new Uint8Array(tiny));

  const rgb = await base().resize(64, 64, { fit: 'inside' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const counts = new Array<number>(HUE_BINS).fill(0);
  let coloured = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const b = hueBin(rgb[i], rgb[i + 1], rgb[i + 2]);
    if (b >= 0) {
      counts[b]++;
      coloured++;
    }
  }
  const hue_hist = counts.map((c) => (coloured ? Math.round((c / coloured) * 10000) / 10000 : 0));

  return {
    width,
    height,
    sharpness: Math.round(sharpness * 100) / 100,
    luma: Math.round((mean / 255) * 10000) / 10000,
    contrast: Math.round(Math.min(1, std / 128) * 10000) / 10000,
    hue_hist,
    phash,
  };
}

export type FeatureDeps = Pick<Deps, 'db' | 's3' | 'bucket'>;

/** Stores (or refreshes) the features of one photo. */
export async function savePhotoFeatures(d: Pick<Deps, 'db'>, assetId: string, f: PickerFeatures): Promise<void> {
  await d.db.query(
    `INSERT INTO asset_picker_features (asset_id, width, height, sharpness, luma, contrast, hue_hist, phash)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     ON CONFLICT (asset_id) DO UPDATE SET width = EXCLUDED.width, height = EXCLUDED.height, sharpness = EXCLUDED.sharpness,
       luma = EXCLUDED.luma, contrast = EXCLUDED.contrast, hue_hist = EXCLUDED.hue_hist, phash = EXCLUDED.phash, computed_at = NOW()`,
    [assetId, f.width, f.height, f.sharpness, f.luma, f.contrast, JSON.stringify(f.hue_hist), f.phash]
  );
}

/** Reads the original, computes the features and stores them. Throws on failure. */
export async function featurePhoto(d: FeatureDeps, asset: { id: string; storage_key: string }): Promise<PickerFeatures> {
  const src = await loadSource(d.s3, d.bucket, asset.storage_key);
  const f = await computeFeatures(src.data, src.width, src.height);
  await savePhotoFeatures(d, asset.id, f);
  return f;
}

/** Same as featurePhoto, but never throws: a feature job must not fail the photo's other work. */
export async function tryFeaturePhoto(d: FeatureDeps, asset: { id: string; storage_key: string }): Promise<void> {
  try {
    await featurePhoto(d, asset);
  } catch (err) {
    console.error('studio picker features: failed', { assetId: asset.id, err: String(err) });
  }
}
