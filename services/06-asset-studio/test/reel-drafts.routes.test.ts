import express from 'express';
import request from 'supertest';
import { createReelDraftsRouter } from '../src/routes/reel-drafts';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (!roles.length) return res.status(401).json({ code: 'UNAUTHORIZED' });
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const MGR = { 'x-test-roles': 'marketing_manager' };
const A1 = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const DID = 'abcd2345';
const state = (over: Record<string, unknown> = {}) => ({
  v: 1, savedAt: 1, step: 'media', kind: 'slideshow', track: null, pickedPhotos: [{ id: A1 }, { id: A1 }], pickedVideo: [], photos: [], title: ' Spring ', ...over,
});

let calls: { sql: string; p: any[] }[];
let rows: any[];
const db = {
  query: async (sql: string, p: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    calls.push({ sql: s, p });
    if (s.startsWith('SELECT') || s.startsWith('INSERT')) return { rows };
    return { rows: [] };
  },
};
const app = () => {
  const a = express();
  a.use('/reel-drafts', express.json({ limit: '1mb' }));
  a.use(express.json());
  a.use(createReelDraftsRouter({ db, bucket: 'lib', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: {} } as any));
  return a;
};

beforeEach(() => {
  calls = [];
  rows = [];
});

describe('reel drafts', () => {
  it('answers a preflight with 204 and no sign-in, on both routes', async () => {
    for (const path of ['/reel-drafts', `/reel-drafts/${DID}`]) {
      const res = await request(app()).options(path).set('Origin', 'https://x').set('Access-Control-Request-Method', 'PUT');
      expect(res.status).toBe(204);
    }
    expect(calls).toHaveLength(0);
  });

  it('is closed without sign-in (401) and outside the marketing team (403)', async () => {
    expect((await request(app()).get('/reel-drafts')).status).toBe(401);
    expect((await request(app()).get('/reel-drafts').set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    expect((await request(app()).delete(`/reel-drafts/${DID}`)).status).toBe(401);
  });

  it('lists drafts with a signed cover link', async () => {
    rows = [{ id: DID, title: 'Spring', step: 'media', photo_count: 2, made_id: null, created_at: 'a', updated_at: 'b', thumb_key: 'thumbs/x.jpg' }, { id: 'zzzz2345', thumb_key: null }];
    const res = await request(app()).get('/reel-drafts').set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: any) => r.cover_url)).toEqual(['https://signed/thumbs/x.jpg', null]);
  });

  it('opens one draft, and 404 for a bad or missing ID', async () => {
    expect((await request(app()).get('/reel-drafts/BAD!').set(MGR)).status).toBe(404);
    expect((await request(app()).get(`/reel-drafts/${DID}`).set(MGR)).status).toBe(404);
    rows = [{ id: DID, state: state(), updated_at: 'b' }];
    const res = await request(app()).get(`/reel-drafts/${DID}`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data.state.step).toBe('media');
  });

  it('saves a draft with its title, count and cover taken from the state', async () => {
    const res = await request(app()).put(`/reel-drafts/${DID}`).set(MGR).send({ state: state() });
    expect(res.status).toBe(200);
    const w = calls.find((c) => c.sql.startsWith('INSERT'))!;
    expect(w.p.slice(0, 1).concat(w.p.slice(2))).toEqual([DID, 'Spring', 'media', 2, A1, null, 'u1']);
  });

  it('refuses a bad ID, a body that is not a draft, and one that is too big', async () => {
    expect((await request(app()).put('/reel-drafts/BAD').set(MGR).send({ state: state() })).status).toBe(400);
    expect((await request(app()).put(`/reel-drafts/${DID}`).set(MGR).send({ state: { v: 1 } })).status).toBe(400);
    expect((await request(app()).put(`/reel-drafts/${DID}`).set(MGR).send({ state: state({ step: 'nope' }) })).status).toBe(400);
    const big = state({ pad: 'x'.repeat(950_000) });
    expect((await request(app()).put(`/reel-drafts/${DID}`).set(MGR).send({ state: big })).status).toBe(413);
    expect(calls.some((c) => c.sql.startsWith('INSERT'))).toBe(false);
  });

  it('deletes a draft (204) and only by a well-formed ID', async () => {
    expect((await request(app()).delete(`/reel-drafts/${DID}`).set(MGR)).status).toBe(204);
    expect(calls[0].sql).toMatch(/^DELETE FROM reel_drafts WHERE id = \$1/);
    expect((await request(app()).delete('/reel-drafts/x').set(MGR)).status).toBe(404);
  });
});
