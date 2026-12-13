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
    req.user = { oid: 'u1', name: 'Pat', roles };
    next();
  },
}));

import app from '../src/app';

const A = '4f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const K = '5f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const mgr = { 'x-test-roles': 'marketing_manager' };
const norm = (s: unknown) => String(s).replace(/\s+/g, ' ');
const sqls = () => mockQuery.mock.calls.map((c) => norm(c[0]));

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('preflight and access', () => {
  it.each([`/assets/${A}/duplicates`, `/assets/${A}/duplicates/undo`, `/assets/${A}/duplicates/hide-again`])('OPTIONS %s is 204 without sign-in', async (p) => {
    expect((await request(app).options(p)).status).toBe(204);
  });
  it('the marketing team only', async () => {
    expect((await request(app).get(`/assets/${A}/duplicates`).set('x-test-roles', 'volunteer')).status).toBe(403);
    expect((await request(app).post(`/assets/${A}/duplicates/undo`).set('x-test-roles', 'volunteer')).status).toBe(403);
    expect((await request(app).post(`/assets/${A}/duplicates/hide-again`).set('x-test-roles', 'volunteer')).status).toBe(403);
  });
});

describe('Undo and Hide again', () => {
  it('Undo sets the row to undone, logs it, and deletes nothing', async () => {
    mockQuery.mockImplementation(async (sql: string) => (norm(sql).startsWith('UPDATE asset_dup_links') ? { rows: [{ asset_id: A, keeper_id: K, kind: 'near', reason: 'bigger picture' }] } : { rows: [] }));
    const res = await request(app).post(`/assets/${A}/duplicates/undo`).set(mgr);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ asset_id: A, state: 'undone' });
    const all = sqls();
    expect(all.some((s) => s.includes("SET state = 'undone'") && s.includes("state = 'hidden'"))).toBe(true);
    expect(all.some((s) => s.includes('INSERT INTO asset_activity'))).toBe(true);
    expect(all.some((s) => /DELETE/i.test(s))).toBe(false);
    const log = mockQuery.mock.calls.find((c) => norm(c[0]).includes('INSERT INTO asset_activity'))!;
    expect(log[1]).toContain('duplicate_undone');
  });

  it('Undo on a photo that is not hidden is a 409 and writes no activity', async () => {
    const res = await request(app).post(`/assets/${A}/duplicates/undo`).set(mgr);
    expect(res.status).toBe(409);
    expect(sqls().some((s) => s.includes('asset_activity'))).toBe(false);
  });

  it('Hide again only works on a copy that was brought back', async () => {
    mockQuery.mockImplementation(async (sql: string) => (norm(sql).startsWith('UPDATE asset_dup_links') ? { rows: [{ asset_id: A, keeper_id: K, kind: 'near', reason: 'x' }] } : { rows: [] }));
    const res = await request(app).post(`/assets/${A}/duplicates/hide-again`).set(mgr);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('hidden');
    expect(sqls().some((s) => s.includes("SET state = 'hidden'") && s.includes("state = 'undone'"))).toBe(true);
  });

  it('a bad id is a 404 before any query', async () => {
    const res = await request(app).post('/assets/not-an-id/duplicates/undo').set(mgr);
    expect(res.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('a failing activity log does not undo the Undo', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockQuery.mockImplementation(async (sql: string) => {
      if (norm(sql).startsWith('UPDATE asset_dup_links')) return { rows: [{ asset_id: A, keeper_id: K, kind: 'near', reason: 'x' }] };
      if (norm(sql).includes('asset_activity')) throw new Error('db down');
      return { rows: [] };
    });
    expect((await request(app).post(`/assets/${A}/duplicates/undo`).set(mgr)).status).toBe(200);
    spy.mockRestore();
  });
});

describe('hidden copies leave the lists', () => {
  it('library search leaves hidden copies out by default', async () => {
    await request(app).get('/library/search').set(mgr);
    const q = sqls().find((s) => s.includes('FROM media_assets WHERE'))!;
    expect(q).toContain("NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = media_assets.id AND dl.state = 'hidden')");
  });
  it('duplicates=hidden shows only the hidden copies', async () => {
    await request(app).get('/library/search?duplicates=hidden').set(mgr);
    const q = sqls().find((s) => s.includes('FROM media_assets WHERE'))!;
    expect(q).toContain("EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = media_assets.id AND dl.state = 'hidden')");
    expect(q).not.toContain('NOT EXISTS (SELECT 1 FROM asset_dup_links');
  });
  it('duplicates=has shows photos that have hidden copies, and not the hidden copies themselves', async () => {
    await request(app).get('/library/search?duplicates=has').set(mgr);
    const q = sqls().find((s) => s.includes('FROM media_assets WHERE'))!;
    expect(q).toContain('NOT EXISTS (SELECT 1 FROM asset_dup_links dl');
    expect(q).toContain('dk.keeper_id = media_assets.id');
  });
  it('a wrong duplicates value is a 400', async () => {
    expect((await request(app).get('/library/search?duplicates=all').set(mgr)).status).toBe(400);
  });
  it('the old list and the facets leave hidden copies out too', async () => {
    await request(app).get('/assets').set(mgr);
    expect(sqls().find((s) => s.includes('FROM media_assets WHERE'))).toContain('NOT EXISTS (SELECT 1 FROM asset_dup_links');
    mockQuery.mockClear();
    await request(app).get('/library/facets').set(mgr);
    expect(sqls().find((s) => s.includes('GROUP BY 1, 2, 3'))).toContain('NOT EXISTS (SELECT 1 FROM asset_dup_links');
  });
  it('rows come back with dup_copies and dup_of', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      const q = norm(sql);
      if (q.includes('FROM media_assets WHERE')) return { rows: [{ id: K, storage_key: null, cursor_key: '2026-01-01' }, { id: A, storage_key: null, cursor_key: '2026-01-01' }] };
      if (q.includes('GROUP BY keeper_id')) return { rows: [{ keeper_id: K, total: '3', hidden: '2' }] };
      if (q.includes('SELECT asset_id, keeper_id, state FROM asset_dup_links')) return { rows: [{ asset_id: A, keeper_id: K, state: 'undone' }] };
      return { rows: [] };
    });
    const res = await request(app).get('/library/search?duplicates=has').set(mgr);
    const byId = Object.fromEntries(res.body.data.map((r: any) => [r.id, r]));
    expect(byId[K]).toMatchObject({ dup_copies: 2, dup_total: 3, dup_of: null, dup_state: null });
    expect(byId[A]).toMatchObject({ dup_copies: 0, dup_total: 0, dup_of: K, dup_state: 'undone' });
  });
  it('a failing duplicate lookup never fails the list', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockQuery.mockImplementation(async (sql: string) => {
      const q = norm(sql);
      if (q.includes('asset_dup_links') && !q.includes('FROM media_assets WHERE')) throw new Error('no grant');
      if (q.includes('FROM media_assets WHERE')) return { rows: [{ id: K, storage_key: null, cursor_key: 'x' }] };
      return { rows: [] };
    });
    const res = await request(app).get('/library/search').set(mgr);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ dup_copies: 0, dup_total: 0, dup_of: null });
    spy.mockRestore();
  });
});

describe('GET /assets/:id/duplicates', () => {
  it('lists the hidden copies under a photo and the photo above a hidden copy, with why', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      const q = norm(sql);
      const base = { media_type: 'photo', storage_key: null, original_name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: '10', title: null, captured_at: null, created_at: '2026-01-01', status: 'active' };
      if (q.includes('WHERE l.keeper_id = $1')) return { rows: [{ ...base, id: A, kind: 'near', state: 'hidden', reason: 'bigger picture (4000x3000 against 640x480)' }] };
      if (q.includes('WHERE l.asset_id = $1')) return { rows: [] };
      return { rows: [] };
    });
    const res = await request(app).get(`/assets/${K}/duplicates`).set(mgr);
    expect(res.status).toBe(200);
    expect(res.body.hidden_under).toBeNull();
    expect(res.body.hidden_copies[0]).toMatchObject({ id: A, state: 'hidden', kind: 'near' });
    expect(res.body.hidden_copies[0].reason).toContain('bigger picture');
  });
});
