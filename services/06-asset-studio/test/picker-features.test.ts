import sharp from 'sharp';
import { computeFeatures, savePhotoFeatures, tryFeaturePhoto } from '../src/picker-features';

/** A test picture with big shapes (stays alike when resized) and some fine detail (so it measures as sharp). */
async function picture(w = 800, h = 1000): Promise<Buffer> {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const big = x < w / 3 ? 230 : x < (2 * w) / 3 ? (y < h / 2 ? 30 : 140) : y < h / 3 ? 90 : 200;
      const fine = (x * 7 + y * 13) % 11 < 3 ? 25 : 0;
      px[i] = Math.min(255, big + fine);
      px[i + 1] = Math.min(255, (y < h / 2 ? 60 : 180) + fine);
      px[i + 2] = Math.min(255, (x < w / 2 ? 200 : 20) + fine);
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

const hamming = (a: string, b: string) => {
  let x = BigInt.asUintN(64, BigInt(a)) ^ BigInt.asUintN(64, BigInt(b));
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
};

describe('picker features', () => {
  it('gives a similar hash for a resized copy and a different one for another picture', async () => {
    const a = await picture();
    const small = await sharp(a).resize(400, 500).jpeg().toBuffer();
    const other = await sharp({ create: { width: 800, height: 1000, channels: 3, background: { r: 10, g: 80, b: 200 } } })
      .composite([{ input: await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer(), left: 0, top: 0 }])
      .jpeg()
      .toBuffer();
    const fa = await computeFeatures(a, 800, 1000);
    const fs = await computeFeatures(small, 400, 500);
    const fo = await computeFeatures(other, 800, 1000);
    expect(hamming(fa.phash, fs.phash)).toBeLessThanOrEqual(6);
    expect(hamming(fa.phash, fo.phash)).toBeGreaterThan(6);
  });

  it('measures lower sharpness for a blurred copy', async () => {
    const a = await picture();
    const blurred = await sharp(a).blur(6).jpeg().toBuffer();
    const fa = await computeFeatures(a, 800, 1000);
    const fb = await computeFeatures(blurred, 800, 1000);
    expect(fb.sharpness).toBeLessThan(fa.sharpness / 3);
  });

  it('reports light, contrast and a normalised hue histogram in range', async () => {
    const f = await computeFeatures(await picture(), 800, 1000);
    expect(f.luma).toBeGreaterThan(0);
    expect(f.luma).toBeLessThan(1);
    expect(f.contrast).toBeGreaterThan(0);
    expect(f.contrast).toBeLessThanOrEqual(1);
    expect(f.hue_hist).toHaveLength(12);
    expect(f.hue_hist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 1);
    // phash fits a signed 64-bit integer
    expect(BigInt(f.phash)).toBeGreaterThanOrEqual(-(2n ** 63n));
    expect(BigInt(f.phash)).toBeLessThan(2n ** 63n);
  });

  it('a grey photo has an all-zero histogram', async () => {
    const grey = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 120, g: 120, b: 120 } } }).jpeg().toBuffer();
    const f = await computeFeatures(grey, 200, 200);
    expect(f.hue_hist.every((v) => v === 0)).toBe(true);
  });

  it('saves with an upsert and never throws from tryFeaturePhoto', async () => {
    const calls: { sql: string; p: any[] }[] = [];
    const db = { query: async (sql: string, p: any[]) => (calls.push({ sql, p }), { rows: [] }) };
    await savePhotoFeatures({ db } as any, 'a1', { width: 1, height: 2, sharpness: 3, luma: 0.5, contrast: 0.5, hue_hist: [0], phash: '5' });
    expect(calls[0].sql).toMatch(/INSERT INTO asset_picker_features/);
    expect(calls[0].sql).toMatch(/ON CONFLICT \(asset_id\) DO UPDATE/);
    expect(calls[0].p[0]).toBe('a1');
    const s3 = { send: async () => { throw new Error('s3 down'); } };
    await expect(tryFeaturePhoto({ db, s3, bucket: 'b' } as any, { id: 'a1', storage_key: 'k' })).resolves.toBeUndefined();
  });
});
