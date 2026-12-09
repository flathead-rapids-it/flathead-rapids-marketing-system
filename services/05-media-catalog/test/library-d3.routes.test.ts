import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = jest.fn(); }, DeleteObjectCommand: class { constructor(public input: any) {} }, GetObjectCommand: class { constructor(public input: any) {} } }));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://signed/x' }));
jest.mock('@aws-sdk/client-eventbridge', () => ({ EventBridgeClient: class { send = jest.fn(); }, PutEventsCommand: class { constructor(public input: unknown) {} } }));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: String(req.headers['x-test-oid'] ?? 'u1'), name: 'Pat', roles };
    next();
  },
}));

import app from '../src/app';

const C = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const A1 = '4f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const A2 = '5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const V = '6f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const mgr = { 'x-test-roles': 'marketing_manager' };
const other = { 'x-test-roles': 'marketing_manager', 'x-test-oid': 'u2' };
const admin = { 'x-test-roles': 'admin', 'x-test-oid': 'u3' };

const sqls = () => mockQuery.mock.calls.map((c) => c[0] as string);
const ran = (frag: string) => sqls().some((s) => s.replace(/\s+/g, ' ').includes(frag));

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('preflight and access', () => {
  it.each(['/collections', '/views', `/collections/${C}/assets`])('OPTIONS %s is 204 without sign-in', async (p) => {
    expect((await request(app).options(p)).status).toBe(204);
  });
  it.each(['/collections', '/views'])('%s needs the marketing team', async (p) => {
    expect((await request(app).get(p).set('x-test-roles', 'volunteer')).status).toBe(403);
    expect((await request(app).post(p).set('x-test-roles', 'volunteer').send({ name: 'x' })).status).toBe(403);
  });
});

describe('collections', () => {
  it('creates one, trimming the name', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT COUNT(*)')) return { rows: [{ n: '0' }] };
      if (q.startsWith('INSERT INTO collections')) return { rows: [{ id: C }] };
      return { rows: [{ id: C, name: 'Spring', count: '0' }] };
    });
    const res = await request(app).post('/collections').set(mgr).send({ name: '  Spring   2026 ' });
    expect(res.status).toBe(201);
    const insert = mockQuery.mock.calls.find((c) => (c[0] as string).startsWith('INSERT INTO collections'))!;
    expect(insert[1]).toEqual(['Spring 2026', '', 'u1', 'Pat']);
  });

  it('refuses an empty, long or non-text name, and a bad id is 404', async () => {
    expect((await request(app).post('/collections').set(mgr).send({ name: '   ' })).status).toBe(400);
    expect((await request(app).post('/collections').set(mgr).send({ name: 'x'.repeat(81) })).status).toBe(400);
    expect((await request(app).post('/collections').set(mgr).send({ name: 5 })).status).toBe(400);
    expect((await request(app).get('/collections/nope').set(mgr)).status).toBe(404);
  });

  it('only the creator or an admin can rename or delete', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT id, name, created_by_oid')) return { rows: [{ id: C, name: 'A', created_by_oid: 'u1' }] };
      return { rows: [{ id: C, count: '0' }], rowCount: 0 };
    });
    expect((await request(app).patch(`/collections/${C}`).set(other).send({ name: 'B' })).status).toBe(403);
    expect((await request(app).delete(`/collections/${C}`).set(other)).status).toBe(403);
    expect((await request(app).patch(`/collections/${C}`).set(mgr).send({ name: 'B' })).status).toBe(200);
    expect((await request(app).delete(`/collections/${C}`).set(admin)).status).toBe(204);
    expect(ran('DELETE FROM collections WHERE id = $1')).toBe(true);
  });

  it('delete removes links in chunks until none are left, and never touches media_assets', async () => {
    let chunks = 2;
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT id, name, created_by_oid')) return { rows: [{ id: C, created_by_oid: 'u1' }] };
      if (q.startsWith('DELETE FROM collection_assets')) return { rowCount: chunks-- > 0 ? 1000 : 0, rows: [] };
      return { rows: [], rowCount: 1 };
    });
    expect((await request(app).delete(`/collections/${C}`).set(mgr)).status).toBe(204);
    expect(sqls().filter((s) => s.startsWith('DELETE FROM collection_assets'))).toHaveLength(3);
    expect(sqls().some((s) => /media_assets/.test(s) && /DELETE|UPDATE/.test(s))).toBe(false);
  });

  it('adds photos: per-photo answer, unknown photos fail, an activity row only for new links', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT id, name FROM collections')) return { rows: [{ id: C, name: 'Spring' }] };
      if (q.includes("FROM media_assets WHERE status = 'active'")) return { rows: [{ id: A1 }] };
      if (q.startsWith('SELECT asset_id FROM collection_assets')) return { rows: [] };
      return { rows: [], rowCount: 1 };
    });
    const res = await request(app).post(`/collections/${C}/assets`).set(mgr).send({ asset_ids: [A1, A2, A1] });
    expect(res.body).toEqual({ ok: [A1], failed: [{ id: A2, code: 'NOT_FOUND' }] });
    expect(ran('ON CONFLICT (collection_id, asset_id) DO NOTHING')).toBe(true);
    const act = mockQuery.mock.calls.find((c) => (c[0] as string).startsWith('INSERT INTO asset_activity'))!;
    expect(act[1][0]).toBe(A1);
    expect(act[1][3]).toBe('collection_added');
  });

  it('adding a photo that is already in writes no activity row', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT id, name FROM collections')) return { rows: [{ id: C, name: 'S' }] };
      if (q.includes("FROM media_assets WHERE status = 'active'")) return { rows: [{ id: A1 }] };
      if (q.startsWith('SELECT asset_id FROM collection_assets')) return { rows: [{ asset_id: A1 }] };
      return { rows: [], rowCount: 1 };
    });
    await request(app).post(`/collections/${C}/assets`).set(mgr).send({ asset_ids: [A1] });
    expect(ran('INSERT INTO asset_activity')).toBe(false);
  });

  it('refuses more than 100 ids, a bad id, or none', async () => {
    const many = Array.from({ length: 101 }, () => A1);
    expect((await request(app).post(`/collections/${C}/assets`).set(mgr).send({ asset_ids: many })).status).toBe(400);
    expect((await request(app).post(`/collections/${C}/assets`).set(mgr).send({ asset_ids: ['x'] })).status).toBe(400);
    expect((await request(app).post(`/collections/${C}/assets`).set(mgr).send({})).status).toBe(400);
  });

  it('removes photos and reports the ones that were not in it', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('SELECT id, name FROM collections')) return { rows: [{ id: C, name: 'S' }] };
      if (q.startsWith('SELECT asset_id FROM collection_assets')) return { rows: [{ asset_id: A1 }] };
      return { rows: [], rowCount: 1 };
    });
    const res = await request(app).post(`/collections/${C}/assets/remove`).set(mgr).send({ asset_ids: [A1, A2] });
    expect(res.body).toEqual({ ok: [A1], failed: [{ id: A2, code: 'NOT_IN_COLLECTION' }] });
  });
});

describe('saved views', () => {
  it('saves one, taking a leading ? off', async () => {
    mockQuery.mockImplementation(async (q: string) => (q.startsWith('SELECT COUNT') ? { rows: [{ n: '0' }] } : { rows: [{ id: V, owner_oid: 'u1' }] }));
    const res = await request(app).post('/views').set(mgr).send({ name: ' Best  goals ', query: '?tags=goal&sort=rating', shared: true });
    expect(res.status).toBe(201);
    expect(res.body.mine).toBe(true);
    expect(mockQuery.mock.calls.at(-1)![1]).toEqual(['Best goals', 'tags=goal&sort=rating', 'u1', 'Pat', true]);
  });

  it('refuses the 31st view, a bad name, and a query that is not a query string', async () => {
    mockQuery.mockResolvedValue({ rows: [{ n: '30' }] });
    expect((await request(app).post('/views').set(mgr).send({ name: 'x', query: '' })).status).toBe(400);
    mockQuery.mockResolvedValue({ rows: [{ n: '0' }] });
    expect((await request(app).post('/views').set(mgr).send({ name: '', query: '' })).status).toBe(400);
    expect((await request(app).post('/views').set(mgr).send({ name: 'x', query: 'a=1 b=2' })).status).toBe(400);
    expect((await request(app).post('/views').set(mgr).send({ name: 'x', query: 'a=1#top' })).status).toBe(400);
    expect((await request(app).post('/views').set(mgr).send({ name: 'x', query: 'q='.padEnd(1001, 'a') })).status).toBe(400);
    expect((await request(app).post('/views').set(mgr).send({ name: 'x', query: '', shared: 'yes' })).status).toBe(400);
  });

  it('lists mine and shared ones', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: V, owner_oid: 'u2', shared: true }] });
    const res = await request(app).get('/views').set(mgr);
    expect(res.body.data[0].mine).toBe(false);
    expect(mockQuery.mock.calls[0][0]).toContain('owner_oid = $1 OR shared = TRUE');
  });

  it('a private view of someone else is 404, a shared one is 403 to change, admin and owner may', async () => {
    const view = (over: object) => ({ id: V, owner_oid: 'u2', shared: false, ...over });
    const mockView = (v: object) => mockQuery.mockImplementation(async (q: string) => (q.startsWith('SELECT') ? { rows: [v] } : { rows: [v], rowCount: 1 }));
    mockView(view({}));
    expect((await request(app).delete(`/views/${V}`).set(mgr)).status).toBe(404);
    mockView(view({ shared: true }));
    expect((await request(app).delete(`/views/${V}`).set(mgr)).status).toBe(403);
    expect((await request(app).patch(`/views/${V}`).set(mgr).send({ name: 'z' })).status).toBe(403);
    expect((await request(app).delete(`/views/${V}`).set(other)).status).toBe(204);
    expect((await request(app).delete(`/views/${V}`).set(admin)).status).toBe(204);
    expect((await request(app).delete('/views/nope').set(mgr)).status).toBe(404);
  });
});

describe('collection filter in /library/search', () => {
  it('limits the list to one collection', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect((await request(app).get(`/library/search?collection=${C}`).set(mgr)).status).toBe(200);
    const sql = sqls().find((s) => s.includes('FROM media_assets WHERE'))!;
    expect(sql).toContain('id IN (SELECT asset_id FROM collection_assets WHERE collection_id = $1)');
    expect((await request(app).get('/library/search?collection=nope').set(mgr)).status).toBe(400);
  });
});
