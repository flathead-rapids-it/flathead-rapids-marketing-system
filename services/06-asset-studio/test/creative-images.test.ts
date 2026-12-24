// Creative image renderer: crop window, size-cap loop, and the image job with a mocked database and S3 and a real sharp on small pictures.
import sharp from 'sharp';
import { getSlot } from '@frys/ad-specs';
import { JOBS } from '../src/creative-render/dispatch.js';
import { jobForSlotKind } from '../src/creative-render/jobs.js';
import { encodeLogo, encodePhoto } from '../src/creative-render/images/encode.js';
import { imageVariantJob } from '../src/creative-render/images/index.js';
import { coverage, focusPixels, plan } from '../src/creative-render/images/window.js';

const M = '6f1a2b3c-0000-4000-8000-000000000001';
const V = '7a000000-0000-4000-8000-000000000002';
const A = '8b000000-0000-4000-8000-000000000003';
const LOGO = '8b000000-0000-4000-8000-000000000004';

/** Cheap deterministic noise (noise does not compress, so byte caps bite). */
function noise(n: number, seed: number): Buffer {
  const raw = Buffer.alloc(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 69069 + 1) >>> 0;
    raw[i] = s >>> 24;
  }
  return raw;
}

/** A noisy picture with a red block as the "face". */
async function photo(w: number, h: number, block?: { x: number; y: number; w: number; h: number }): Promise<Buffer> {
  let img = sharp(noise(w * h * 3, 12345), { raw: { width: w, height: h, channels: 3 } });
  if (block) {
    const b = await sharp({ create: { width: block.w, height: block.h, channels: 3, background: '#ff0000' } }).png().toBuffer();
    img = img.composite([{ input: b, left: block.x, top: block.y }]);
  }
  return img.jpeg({ quality: 95 }).toBuffer();
}

jest.setTimeout(60000);

describe('window maths', () => {
  it('turns fractions into pixels and refuses a bad box', () => {
    expect(focusPixels({ box: { x: 0.5, y: 0.25, w: 0.25, h: 0.5 }, source: 'faces' }, 400, 200)).toEqual({ box: { x: 200, y: 50, w: 100, h: 100 }, source: 'faces' });
    expect(focusPixels({ box: { x: 0.9, y: 0, w: 0.3, h: 1 } }, 400, 200)).toBeNull();
    expect(focusPixels(null, 400, 200)).toBeNull();
  });
  it('keeps the focus box inside a 4:5 window of a wide photo, and does not enlarge', () => {
    const p = plan(2000, 1000, { w: 1080, h: 1350 }, { x: 1500, y: 300, w: 200, h: 200 });
    expect(p.crop.h).toBe(1000);
    expect(p.crop.w).toBe(800);
    expect(p.kept).toBe(1);
    expect(p.crop.x).toBeLessThanOrEqual(1500);
    expect(p.crop.x + p.crop.w).toBeGreaterThanOrEqual(1700);
    expect(p.out).toEqual({ w: 800, h: 1000 });
  });
  it('reports a cut focus box', () => {
    const p = plan(2000, 1000, { w: 1080, h: 1350 }, { x: 100, y: 100, w: 1600, h: 400 });
    expect(p.kept).toBeLessThan(0.6);
    expect(coverage({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 })).toBe(0);
    expect(coverage({ x: 0, y: 0, w: 10, h: 10 }, null)).toBe(1);
  });
});

describe('size-cap loop', () => {
  const crop = { x: 0, y: 0, w: 800, h: 1000 };
  it('lowers JPEG quality until the file fits, and never goes under the floor', async () => {
    const src = await photo(800, 1000);
    const free = await encodePhoto({ src, crop, out: { w: 800, h: 1000 } });
    expect(free.how).toBe('q90');
    const cap = Math.round(free.data.length * 0.6);
    const e = await encodePhoto({ src, crop, out: { w: 800, h: 1000 }, maxBytes: cap, floor: { w: 480, h: 600 } });
    expect(e.underCap).toBe(true);
    expect(e.data.length).toBeLessThanOrEqual(cap);
    const tiny = await encodePhoto({ src, crop, out: { w: 800, h: 1000 }, maxBytes: 100, floor: { w: 480, h: 600 } });
    expect(tiny.underCap).toBe(false);
    expect(tiny.width).toBeGreaterThanOrEqual(480);
    expect(tiny.height).toBeGreaterThanOrEqual(600);
  });
  it('logo: stays a PNG, drops colours under its cap, and keeps transparency', async () => {
    const raw = noise(300 * 300 * 4, 7);
    for (let i = 0; i < raw.length; i += 4) raw[i + 3] = i < 4 * 300 * 10 ? 0 : 255;
    const src = await sharp(raw, { raw: { width: 300, height: 300, channels: 4 } }).png().toBuffer();
    const base = { src, crop: { x: 0, y: 0, w: 300, h: 300 }, out: { w: 300, h: 300 } };
    const full = await encodeLogo(base);
    expect(full.ext).toBe('png');
    const e = await encodeLogo({ ...base, maxBytes: Math.round(full.data.length / 3), floor: { w: 144, h: 144 } });
    expect(e.how).toContain('palette');
    expect(e.underCap).toBe(true);
    const meta = await sharp(e.data).metadata();
    expect([meta.format, meta.hasAlpha]).toEqual(['png', true]);
  });
});

describe('dispatcher entry', () => {
  it('is wired for image and logo slots', () => {
    expect(JOBS.image_variant).toBe(imageVariantJob);
    expect(jobForSlotKind('image')).toBe('image_variant');
    expect(jobForSlotKind('logo')).toBe('image_variant');
    expect(jobForSlotKind('text')).toBeNull();
  });
});

// ---- the job ----

let master: any;
let variant: any;
let calls: { s: string; p: any[] }[];
let puts: { key: string; body: Buffer; type: string }[];
let files: Record<string, Buffer>;
const mkDeps = () => ({
  bucket: 'lib',
  db: {
    query: async (s: string, p: any[] = []) => {
      s = s.replace(/\s+/g, ' ').trim();
      calls.push({ s, p });
      if (s.startsWith('SELECT') && s.includes('FROM creative_variants')) return { rows: variant ? [variant] : [] };
      if (s.startsWith('SELECT focal')) return { rows: [{ focal: master.focal ?? null, logo_asset_id: master.logo_asset_id ?? null }] };
      if (s.startsWith('SELECT') && s.includes('FROM creative_masters')) return { rows: master ? [master] : [] };
      if (s.startsWith('UPDATE creative_variants SET status = $2')) return { rows: [{ id: V }] };
      if (s.includes("SET status = 'rendering'")) return { rows: variant.status === 'pending' ? [{ id: V }] : [] };
      if (s.includes('FROM media_assets')) return { rows: p[0] in files ? [{ id: p[0], media_type: 'photo', storage_key: `k/${p[0]}` }] : [] };
      return { rows: [] };
    },
  },
  s3: {
    send: async (cmd: any) => {
      const n = cmd.constructor.name;
      if (n === 'GetObjectCommand') {
        const b = files[cmd.input.Key.slice(2)];
        return { Body: { transformToByteArray: async () => new Uint8Array(b) } };
      }
      if (n === 'PutObjectCommand') puts.push({ key: cmd.input.Key, body: cmd.input.Body, type: cmd.input.ContentType });
      return {};
    },
  } as any,
});
const setSlot = (id: string) => {
  const slot = getSlot(id)!;
  variant = { id: V, master_id: M, media_version: 1, slot_id: slot.id, spec_hash: slot.spec_hash, status: 'pending', stale_reason: null };
  return slot;
};
const done = () => calls.filter((c) => c.s.startsWith('UPDATE creative_variants SET status') && !c.s.includes("'rendering'") && !c.s.includes("'blocked'"));
const blockedWith = () => calls.find((c) => c.s.includes("SET status = 'blocked'"))?.p[1];
const checksOf = () => JSON.parse(done()[0].p[9]);

beforeEach(async () => {
  calls = []; puts = [];
  files = { [A]: await photo(2000, 1000, { x: 1500, y: 300, w: 200, h: 200 }) };
  master = { id: M, kind: 'image', media_version: 1, source: { kind: 'photo', asset_id: A }, audio_policy: 'none', consent_state: 'clear', focal: { box: { x: 0.75, y: 0.3, w: 0.1, h: 0.2 }, source: 'faces' } };
});

describe('imageVariantJob', () => {
  it('Meta Feed 4:5: crops around the face, uploads a jpg of the right shape, and passes the rules', async () => {
    const slot = setSlot('meta.fb_feed.image_4x5');
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBe(`creatives/${M}/v1/meta.fb_feed.image_4x5-800x1000-${slot.spec_hash.slice(0, 8)}.jpg`);
    expect(puts[0].type).toBe('image/jpeg');
    const meta = await sharp(puts[0].body).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([800, 1000, 'jpeg']);
    expect(meta.exif).toBeUndefined();
    const checks = checksOf();
    expect(checks.find((c: any) => c.id === 'ratio').ok).toBe(true);
    expect(checks.find((c: any) => c.id === 'focus_kept').ok).toBe(true);
    expect(done()[0].p[1]).not.toBe('invalid');
    const crop = JSON.parse(calls.find((c) => c.s.startsWith('UPDATE creative_variants SET crop'))!.p[1]);
    expect(crop.kept).toBe(1);
    expect(crop.window.h).toBe(1000);
  });

  it('Google 4:5: ratio and the 5 MB cap pass', async () => {
    setSlot('google.dg.image_4x5');
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    const checks = checksOf();
    expect(checks.find((c: any) => c.id === 'ratio').ok).toBe(true);
    expect(checks.find((c: any) => c.id === 'bytes').ok).toBe(true);
  });

  it('marks the row invalid when the face cannot fit the crop', async () => {
    setSlot('meta.fb_stories.image');
    master.focal = { box: { x: 0.05, y: 0.1, w: 0.9, h: 0.8 }, source: 'faces' };
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    expect(done()[0].p[1]).toBe('invalid');
    const k = checksOf().find((c: any) => c.id === 'focus_kept');
    expect(k.ok).toBe(false);
    expect(k.message).toContain('cuts the main subject');
  });

  it('a small photo is not enlarged: the minimum-size rule fails honestly', async () => {
    files[A] = await photo(500, 500);
    setSlot('meta.fb_feed.image_4x5');
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    expect(done()[0].p[1]).toBe('invalid');
    expect((await sharp(puts[0].body).metadata()).width).toBeLessThanOrEqual(500);
    expect(checksOf().find((c: any) => c.id === 'size_min').ok).toBe(false);
  });

  it('safe zone: a subject low in a 9:16 frame is reported as outside', async () => {
    setSlot('meta.ig_stories.image');
    master.focal = { box: { x: 0.5, y: 0.8, w: 0.1, h: 0.15 }, source: 'labels' };
    await imageVariantJob(mkDeps() as any, { variant_id: V });
    const s = checksOf().filter((c: any) => c.id === 'overlay_in_safe');
    expect(s.some((c: any) => !c.ok && c.message.includes('main subject'))).toBe(true);
  });

  it('works with no focal box (default window)', async () => {
    setSlot('x.card.image_1x1');
    master.focal = null;
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    expect((await sharp(puts[0].body).metadata()).width).toBe(1000);
  });

  it('logo slot: reads the master logo, fits it whole, and writes a square PNG', async () => {
    setSlot('google.dg.logo_1x1');
    master.logo_asset_id = LOGO;
    files[LOGO] = await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 80, b: 160, alpha: 0.5 } } }).png().toBuffer();
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('done');
    expect(puts[0].key).toMatch(/\.png$/);
    const meta = await sharp(puts[0].body).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(meta.height);
    expect(meta.width).toBeLessThanOrEqual(400);
    expect(checksOf().find((c: any) => c.id === 'bytes').ok).toBe(true);
  });

  it('blocks, not fails, what it cannot make', async () => {
    setSlot('meta.fb_feed.image_4x5');
    master.kind = 'video'; master.source = { kind: 'reel' };
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('blocked');
    expect(blockedWith()).toBe('source_not_supported');

    calls = [];
    setSlot('google.dg.logo_1x1');
    master.logo_asset_id = null;
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('blocked');
    expect(blockedWith()).toBe('logo_missing');

    calls = [];
    setSlot('meta.ig_reels.video');
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('blocked');
    expect(blockedWith()).toBe('not_an_image_slot');
    expect(puts).toHaveLength(0);
  });

  it('fails closed on consent: no photo is read', async () => {
    setSlot('meta.fb_feed.image_4x5');
    master.consent_state = 'unknown';
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('blocked');
    expect(blockedWith()).toBe('consent_unknown');
    expect(calls.some((c) => c.s.includes('media_assets'))).toBe(false);
  });

  it('fails with our own words when the photo is gone or is not a picture, and does not throw', async () => {
    setSlot('meta.fb_feed.image_4x5');
    delete files[A];
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('failed');
    expect(calls.find((c) => c.s.includes("SET status = 'failed'"))!.p[1]).toBe('The photo is not in the Library any more.');

    calls = [];
    setSlot('meta.fb_feed.image_4x5');
    files[A] = Buffer.from('not an image');
    expect(await imageVariantJob(mkDeps() as any, { variant_id: V })).toBe('failed');
    expect(calls.find((c) => c.s.includes("SET status = 'failed'"))!.p[1]).toBe('The image could not be made. Ask for the size again.');
    expect(puts).toHaveLength(0);
  });
});
