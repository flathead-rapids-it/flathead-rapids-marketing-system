import sharp from 'sharp';
import { computeFeatures } from '../src/picker-features';
import { greySignature, hamming, isCandidatePair, isNearDuplicate, keeperReason, meanAbsDiff, pickKeeper, sameShape, type Copy } from '../src/dup-cluster';

const copy = (over: Partial<Copy> & { id: string }): Copy => ({
  width: 4000,
  height: 3000,
  size_bytes: 3_000_000,
  captured_at: '2026-11-01T10:00:00Z',
  created_at: '2026-11-02T10:00:00Z',
  ...over,
});

describe('hamming', () => {
  it('counts different bits, also for negative (signed) values', () => {
    expect(hamming('0', '0')).toBe(0);
    expect(hamming('1', '3')).toBe(1);
    expect(hamming('-1', '0')).toBe(64);
    expect(hamming(String(-(2n ** 63n)), String(2n ** 63n - 1n))).toBe(64);
  });
});

describe('sameShape', () => {
  it('allows 2% and no more, and a turned picture is not the same shape', () => {
    expect(sameShape({ width: 4000, height: 3000 }, { width: 1000, height: 750 })).toBe(true);
    expect(sameShape({ width: 4000, height: 3000 }, { width: 1000, height: 780 })).toBe(false);
    expect(sameShape({ width: 4000, height: 3000 }, { width: 3000, height: 4000 })).toBe(false);
    expect(sameShape({ width: 0, height: 3000 }, { width: 3000, height: 3000 })).toBe(false);
  });
});

describe('pickKeeper (plan 5.3)', () => {
  it('more pixels wins over a bigger file', () => {
    const big = copy({ id: 'a', width: 4000, height: 3000, size_bytes: 1_000_000 });
    const small = copy({ id: 'b', width: 2000, height: 1500, size_bytes: 5_000_000 });
    expect(pickKeeper([small, big]).id).toBe('a');
  });
  it('same pixels: the bigger (less compressed) file wins', () => {
    expect(pickKeeper([copy({ id: 'a', size_bytes: 1_000_000 }), copy({ id: 'b', size_bytes: 3_000_000 })]).id).toBe('b');
  });
  it('same pixels and size: the copy that still has its date wins, and that never beats pixel count', () => {
    expect(pickKeeper([copy({ id: 'a', captured_at: null }), copy({ id: 'b' })]).id).toBe('b');
    expect(pickKeeper([copy({ id: 'a', captured_at: null, width: 5000 }), copy({ id: 'b' })]).id).toBe('a');
  });
  it('then the earlier upload, then the smaller id, whatever the order of the list', () => {
    const early = copy({ id: 'z', created_at: '2026-10-01T00:00:00Z' });
    const late = copy({ id: 'a', created_at: '2026-12-01T00:00:00Z' });
    expect(pickKeeper([late, early]).id).toBe('z');
    const t1 = copy({ id: 'a' });
    const t2 = copy({ id: 'b' });
    expect(pickKeeper([t2, t1]).id).toBe('a');
    expect(pickKeeper([t1, t2]).id).toBe('a');
  });
  it('says why in plain words', () => {
    expect(keeperReason(copy({ id: 'a' }), copy({ id: 'b', width: 2000, height: 1500 }))).toContain('bigger picture');
    expect(keeperReason(copy({ id: 'a' }), copy({ id: 'b', size_bytes: 1 }))).toContain('bigger file');
    expect(keeperReason(copy({ id: 'a' }), copy({ id: 'b', captured_at: null }))).toContain('date');
    expect(keeperReason(copy({ id: 'a' }), copy({ id: 'b' }))).toBe('uploaded first');
  });
  it('throws on an empty list', () => {
    expect(() => pickKeeper([])).toThrow();
  });
});

/** A scene with big shapes. */
async function scene(w: number, h: number): Promise<Buffer> {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      px[i] = x < w / 3 ? 230 : x < (2 * w) / 3 ? (y < h / 2 ? 30 : 140) : y < h / 3 ? 90 : 200;
      px[i + 1] = y < h / 2 ? 60 : 180;
      px[i + 2] = x < w / 2 ? 200 : 20;
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

describe('near duplicate: hash, shape, then pixels', () => {
  it('a smaller, recompressed copy is the same picture', async () => {
    const a = await scene(1600, 1200);
    const small = await sharp(a).resize(640, 480).jpeg({ quality: 50 }).toBuffer();
    const fa = await computeFeatures(a, 1600, 1200);
    const fs = await computeFeatures(small, 640, 480);
    expect(isCandidatePair({ width: 1600, height: 1200, phash: fa.phash }, { width: 640, height: 480, phash: fs.phash })).toBe(true);
    expect(isNearDuplicate(meanAbsDiff(await greySignature(a), await greySignature(small)))).toBe(true);
  });

  it('two different plain scenes (same hash, like sky or court lines) are NOT the same picture', async () => {
    // The same gradient at two brightness levels: the hash compares neighbours only, so it cannot tell them apart. The pixel check can.
    const grad = (base: number) => {
      const px = Buffer.alloc(300 * 200);
      for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) px[y * 300 + x] = base + Math.floor((x / 300) * 40);
      return sharp(px, { raw: { width: 300, height: 200, channels: 1 } }).jpeg({ quality: 95 }).toBuffer();
    };
    const dark = await grad(40);
    const light = await grad(150);
    const fd = await computeFeatures(dark, 300, 200);
    const fl = await computeFeatures(light, 300, 200);
    expect(isCandidatePair({ width: 300, height: 200, phash: fd.phash }, { width: 300, height: 200, phash: fl.phash })).toBe(true);
    expect(isNearDuplicate(meanAbsDiff(await greySignature(dark), await greySignature(light)))).toBe(false);
  });

  it('a different crop shape is not even a candidate', () => {
    expect(isCandidatePair({ width: 4000, height: 3000, phash: '0' }, { width: 3000, height: 3000, phash: '0' })).toBe(false);
  });

  it('signatures have one size whatever the picture size', async () => {
    expect((await greySignature(await scene(800, 600))).length).toBe(64 * 64);
    expect((await greySignature(await scene(300, 900))).length).toBe(64 * 64);
  });
});
