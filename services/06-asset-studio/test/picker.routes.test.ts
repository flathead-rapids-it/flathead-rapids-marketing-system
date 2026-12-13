import express from 'express';
import request from 'supertest';
import { createPickerRouter } from '../src/routes/picker';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (!roles.length) return res.status(401).json({ code: 'UNAUTHORIZED' });
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));

const MGR = { 'x-test-roles': 'marketing_manager' };
const uid = (n: number) => `3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e${String(n).padStart(2, '0')}`;
// Each photo sets a different set of whole bytes, so any two hashes differ by 8 bits or more (the near-duplicate rule keeps them all).
const hash = (n: number) => {
  let x = 0n;
  for (let b = 0; b < 8; b++) if ((n >> b) & 1) x |= 0xffn << BigInt(b * 8);
  return String(BigInt.asIntN(64, x ^ 0x5a5a5a5a5a5a5a5an));
};

const photo = (n: number, over: Record<string, unknown> = {}) => ({
  id: uid(n), tags: [], captured_at: new Date(Date.UTC(2026, 5, 1, 10, n)).toISOString(), rating: null, flag: null,
  width: 1600, height: 2000, sharpness: 200, luma: 0.55, contrast: 0.5, hue_hist: [1, 2, 3], phash: String(1n << BigInt(n)), scanned: true, ...over,
});

let pool: any[];
let detections: any[];
let queries: { sql: string; p: any[] }[];

const db = {
  query: async (sql: string, p: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    queries.push({ sql: s, p });
    if (s.includes('FROM media_assets a LEFT JOIN asset_picker_features')) return { rows: pool };
    if (s.includes('FROM face_detections')) return { rows: detections.filter((d) => p.includes(d.asset_id)) };
    if (s.includes('LEFT JOIN asset_thumbs')) return { rows: p.map((id: string) => ({ id, title: null, original_name: `${id}.jpg`, storage_key: `assets/${id}.jpg`, thumb_key: `thumbs/${id}.jpg` })) };
    throw new Error(`unexpected query: ${s}`);
  },
};

const app = () => {
  const a = express();
  a.use(express.json());
  a.use(createPickerRouter({ db, s3: {}, rekognition: {}, bucket: 'lib', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: {} } as any));
  return a;
};

beforeEach(() => {
  queries = [];
  pool = Array.from({ length: 12 }, (_, i) => photo(i + 1, { phash: hash(i + 1) }));
  detections = pool.map((r, i) => ({ asset_id: r.id, face_id: `face-${i}`, bbox: { left: 0.1, top: 0.1, width: 0.1, height: 0.1 } }));
});

describe('POST /reels/pick', () => {
  it('answers a preflight with 204 and no sign-in', async () => {
    const res = await request(app()).options('/reels/pick').set('Origin', 'https://x').set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
  });

  it('is closed without sign-in (401) and to people outside the marketing team (403)', async () => {
    expect((await request(app()).post('/reels/pick').send({ mood: 'calm' })).status).toBe(401);
    expect((await request(app()).post('/reels/pick').set({ 'x-test-roles': 'volunteer' }).send({ mood: 'calm' })).status).toBe(403);
  });

  it('checks the body', async () => {
    for (const body of [{}, { mood: 'sad' }, { mood: 'calm', count: 0 }, { mood: 'calm', count: 31 }, { mood: 'calm', count: 2.5 }, { mood: 'calm', from: 'soon' }, { mood: 'calm', seed_asset_id: 'x' }]) {
      const res = await request(app()).post('/reels/pick').set(MGR).send(body);
      expect(res.status).toBe(400);
    }
  });

  it('suggests photos with reasons, a signed picture link; no face id leaks', async () => {
    const res = await request(app()).post('/reels/pick').set(MGR).send({ mood: 'joyful', count: 6 });
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.picks).toHaveLength(6);
    expect(d.picks[0].thumb_url).toMatch(/^https:\/\/signed\/thumbs\//);
    expect(d.picks[0].role).toBe('hero');
    expect(JSON.stringify(res.body)).not.toMatch(/face-\d/);
  });

  it('returns the seed; the same seed gives the same set; no seed draws a new one', async () => {
    pool = Array.from({ length: 40 }, (_, i) => photo(i + 1, { phash: hash(i + 1), tags: i % 3 ? [] : ['smiling'] }));
    detections = pool.map((r, i) => ({ asset_id: r.id, face_id: `face-${i}`, bbox: { left: 0.1, top: 0.1, width: 0.1, height: 0.1 } }));
    const ask = (body: object) => request(app()).post('/reels/pick').set(MGR).send({ mood: 'joyful', count: 6, ...body });
    const a = (await ask({ seed: 5 })).body.data;
    const b = (await ask({ seed: 5 })).body.data;
    expect(a.seed).toBe(5);
    expect(b.picks.map((p: any) => p.asset_id)).toEqual(a.picks.map((p: any) => p.asset_id));
    const free = (await ask({})).body.data;
    expect(Number.isInteger(free.seed)).toBe(true);
    for (const bad of [{ seed: -1 }, { seed: 1.5 }, { seed: 'x' }, { avoid: ['x'] }, { avoid: 'x' }]) expect((await ask(bad)).status).toBe(400);
    expect((await ask({ seed: 6, avoid: a.picks.map((p: any) => p.asset_id) })).status).toBe(200);
  });

  it('never returns a photo that is not scanned, has no features, or is rejected by hand (the picker drops them and counts them)', async () => {
    pool[0] = { ...pool[0], scanned: false };
    pool[1] = { ...pool[1], phash: null, width: null };
    const res = await request(app()).post('/reels/pick').set(MGR).send({ mood: 'calm', count: 12 });
    const ids = res.body.data.picks.map((p: any) => p.asset_id);
    expect(ids).not.toContain(pool[0].id);
    expect(ids).not.toContain(pool[1].id);
    expect(res.body.data.dropped).toMatchObject({ not_scanned: 1, no_features: 1 });
    const q = queries[0].sql;
    expect(q).toMatch(/a\.status = 'active'/);
    expect(q).toMatch(/a\.media_type = 'photo'/);
    expect(q).toMatch(/a\.flag <> 'reject'/);
    // a hidden duplicate is never in the pool
    expect(q).toContain("NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = a.id AND dl.state = 'hidden')");
  });

  it('passes the date filter as parameters, not text', async () => {
    await request(app()).post('/reels/pick').set(MGR).send({ mood: 'hype', from: '2026-06-01', to: '2026-06-02' });
    expect(queries[0].p).toEqual(['2026-06-01', '2026-06-02']);
    expect(queries[0].sql).not.toMatch(/2026-06/);
  });

  it('returns an empty list when nothing qualifies', async () => {
    pool = [];
    const res = await request(app()).post('/reels/pick').set(MGR).send({ mood: 'hype' });
    expect(res.status).toBe(200);
    expect(res.body.data.picks).toEqual([]);
  });

  it('answers 500 without detail when the database fails', async () => {
    const bad = express();
    bad.use(express.json());
    bad.use(createPickerRouter({ db: { query: async () => { throw new Error('secret db detail'); } }, s3: {}, rekognition: {}, bucket: 'b', sign: async () => '', auth: {} } as any));
    const res = await request(bad).post('/reels/pick').set(MGR).send({ mood: 'calm' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/secret/);
  });
});
