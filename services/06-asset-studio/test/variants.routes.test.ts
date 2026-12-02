import express from 'express';
import request from 'supertest';
import sharp from 'sharp';
import { createVariantsRouter } from '../src/routes/variants';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const VAR = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const MGR = { 'x-test-roles': 'marketing_manager' };

let image: Buffer;
const puts: any[] = [];
const queries: { sql: string; params: unknown[] }[] = [];
let variantRows: any[] = [];
let assetRow: any;
let faces: any[] = [];

const deps = () => ({
  db: {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('FROM media_assets')) return { rows: assetRow ? [assetRow] : [] };
      if (sql.includes('FROM asset_variants WHERE asset_id')) return { rows: variantRows };
      if (sql.includes('FROM asset_variants WHERE id')) return { rows: variantRows.filter((v) => v.id === params[0]) };
      if (sql.startsWith('INSERT')) return { rows: [{ id: VAR, preset: params[2], focus_source: params[9], status: 'complete' }] };
      if (sql.startsWith('UPDATE')) return { rows: [{ id: params[8], focus_source: params[6], status: 'complete', crop_x: params[2], crop_y: params[3] }] };
      return { rows: [] };
    },
  },
  s3: {
    send: async (cmd: any) => {
      if (cmd.constructor.name === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
      puts.push(cmd.input);
      return {};
    },
  } as any,
  rekognition: { send: async () => ({ FaceDetails: faces }) } as any,
  bucket: 'library',
  sign: async (b: string, k: string, e: number) => `https://signed/${b}/${k}?ttl=${e}`,
  auth: { tenantId: 't', clientId: 'c' },
});

const app = () => {
  const a = express();
  a.use(express.json());
  a.use(createVariantsRouter(deps()));
  return a;
};

beforeAll(async () => {
  // 400x300 landscape, EXIF says "turn a quarter", so people see it as 300x400.
  image = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#2a7' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
});
beforeEach(() => {
  puts.length = 0;
  queries.length = 0;
  variantRows = [];
  faces = [];
  assetRow = { id: ASSET, media_type: 'photo', storage_key: 'assets/a.jpg' };
});

describe('POST /assets/:id/variants/auto', () => {
  it('makes four JPEGs of the exact preset sizes under variants/', async () => {
    const res = await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR);
    expect(res.status).toBe(201);
    expect(res.body.data).toHaveLength(4);
    expect(puts).toHaveLength(5); // 4 post images + the library thumbnail
    expect(puts.some((p) => p.Key === `thumbs/${ASSET}.jpg`)).toBe(true);
    const sizes: Record<string, [number, number]> = { facebook_feed: [1200, 630], square: [1080, 1080], ig_portrait: [1080, 1350], story: [1080, 1920] };
    for (const p of puts.filter((p) => p.Key.startsWith('variants/'))) {
      const name = /\/([a-z_]+)\.jpg$/.exec(p.Key)![1];
      expect(p.Key).toBe(`variants/${ASSET}/${name}.jpg`);
      expect(p.Bucket).toBe('library');
      expect(p.ContentType).toBe('image/jpeg');
      const m = await sharp(p.Body).metadata();
      expect([m.format, m.width, m.height]).toEqual(['jpeg', ...sizes[name]]);
    }
  });

  it('uses the upright size for the crop (EXIF rotation honoured)', async () => {
    await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR);
    const insert = queries.find((q) => q.sql.startsWith('INSERT') && q.params[2] === 'square')!;
    // upright image is 300x400, so the biggest square is 300x300, on the upper third
    expect(insert.params.slice(5, 9)).toEqual([0, 10, 300, 300]);
  });

  it('follows a detected face', async () => {
    faces = [{ BoundingBox: { Left: 0.4, Top: 0.8, Width: 0.1, Height: 0.1 } }];
    await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR);
    const insert = queries.find((q) => q.sql.startsWith('INSERT') && q.params[2] === 'square')!;
    expect(insert.params[6]).toBe(100); // window moved down to the face
  });

  it('updates an existing auto variant and leaves a manual one alone', async () => {
    variantRows = [
      { id: 'v-auto', preset: 'square', focus_source: 'auto' },
      { id: 'v-man', preset: 'story', focus_source: 'manual' },
    ];
    const res = await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR);
    expect(res.body.data).toHaveLength(4);
    expect(queries.filter((q) => q.sql.startsWith('UPDATE')).map((q) => q.params[8])).toEqual(['v-auto']);
    expect(puts.some((p) => p.Key.endsWith('/story.jpg'))).toBe(false);
  });

  it('reset=<preset> redoes that manual crop as auto and keeps other manual crops', async () => {
    variantRows = [
      { id: 'v-man', preset: 'story', focus_source: 'manual' },
      { id: 'v-sq', preset: 'square', focus_source: 'manual' },
    ];
    const res = await request(app()).post(`/assets/${ASSET}/variants/auto`).query({ reset: 'story' }).set(MGR);
    expect(res.status).toBe(201);
    const updates = queries.filter((q) => q.sql.startsWith('UPDATE'));
    expect(updates.map((q) => q.params[8])).toEqual(['v-man']);
    expect(updates[0].params[6]).toBe('auto');
    expect(puts.some((p) => p.Key.endsWith('/story.jpg'))).toBe(true);
    expect(puts.some((p) => p.Key.endsWith('/square.jpg'))).toBe(false);
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`).query({ reset: 'nope' }).set(MGR)).status).toBe(400);
  });

  it('rejects non-photos with 422 and unknown assets with 404', async () => {
    assetRow.media_type = 'video';
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR)).status).toBe(422);
    assetRow = undefined;
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`).set(MGR)).status).toBe(404);
    expect((await request(app()).post('/assets/nope/variants/auto').set(MGR)).status).toBe(404);
  });

  it('is closed to volunteers and anonymous callers, open to admins', async () => {
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`)).status).toBe(403);
    expect((await request(app()).post(`/assets/${ASSET}/variants/auto`).set({ 'x-test-roles': 'admin' })).status).toBe(201);
  });
});

describe('GET /assets/:id/variants', () => {
  it('lists, filters by platform, and checks the platform name', async () => {
    variantRows = [{ id: VAR }];
    const ok = await request(app()).get(`/assets/${ASSET}/variants`).query({ platform: 'instagram' }).set(MGR);
    expect(ok.body.data).toEqual([{ id: VAR }]);
    expect(queries.at(-1)!.sql).toContain('platform = $2');
    expect((await request(app()).get(`/assets/${ASSET}/variants`).query({ platform: "x'; DROP" }).set(MGR)).status).toBe(400);
    assetRow = undefined;
    expect((await request(app()).get(`/assets/${ASSET}/variants`).set(MGR)).status).toBe(404);
  });
});

describe('PATCH /variants/:id', () => {
  beforeEach(() => {
    variantRows = [{ id: VAR, asset_id: ASSET, preset: 'square', focus_source: 'auto' }];
  });

  it('regenerates from the manual rectangle and sets focus_source manual', async () => {
    const res = await request(app()).patch(`/variants/${VAR}`).set(MGR).send({ crop_x: 0, crop_y: 100, crop_w: 300, crop_h: 300 });
    expect(res.status).toBe(200);
    expect(res.body.focus_source).toBe('manual');
    expect(puts).toHaveLength(1);
    expect(puts[0].Key).toBe(`variants/${ASSET}/square.jpg`);
    const m = await sharp(puts[0].Body).metadata();
    expect([m.width, m.height]).toEqual([1080, 1080]);
  });

  it('rejects wrong shape, out-of-bounds and missing values with 400', async () => {
    for (const body of [{ crop_x: 0, crop_y: 0, crop_w: 300, crop_h: 200 }, { crop_x: 0, crop_y: 200, crop_w: 300, crop_h: 300 }, { crop_x: 0, crop_y: 0, crop_w: 300, crop_h: 297 }, {}]) {
      expect((await request(app()).patch(`/variants/${VAR}`).set(MGR).send(body)).status).toBe(400);
    }
    expect(puts).toHaveLength(0);
  });

  it('rejects a 1x1 crop with 400 and a clear message', async () => {
    const res = await request(app()).patch(`/variants/${VAR}`).set(MGR).send({ crop_x: 0, crop_y: 0, crop_w: 1, crop_h: 1 });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/too small.*64x64/);
    expect(puts).toHaveLength(0);
  });

  it('404 for an unknown variant, 403 for a volunteer', async () => {
    expect((await request(app()).patch(`/variants/${ASSET}`).set(MGR).send({})).status).toBe(404);
    expect((await request(app()).patch(`/variants/${VAR}`).set({ 'x-test-roles': 'volunteer' }).send({})).status).toBe(403);
  });
});

describe('GET /variants/:id/view-url', () => {
  it('returns a signed link', async () => {
    variantRows = [{ id: VAR, status: 'complete', storage_key: 'variants/a/square.jpg', width: 1080, height: 1080 }];
    const res = await request(app()).get(`/variants/${VAR}/view-url`).set(MGR);
    expect(res.body).toEqual({ url: 'https://signed/library/variants/a/square.jpg?ttl=900', storage_key: 'variants/a/square.jpg', expires_in: 900, width: 1080, height: 1080, mime_type: 'image/jpeg' });
  });
  it('409 when not complete, 404 when unknown', async () => {
    variantRows = [{ id: VAR, status: 'processing', storage_key: 'k' }];
    expect((await request(app()).get(`/variants/${VAR}/view-url`).set(MGR)).status).toBe(409);
    variantRows = [];
    expect((await request(app()).get(`/variants/${VAR}/view-url`).set(MGR)).status).toBe(404);
  });
});
