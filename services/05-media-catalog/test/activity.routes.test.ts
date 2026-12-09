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
    req.user = { oid: 'u1', roles };
    next();
  },
}));

import app from '../src/app';

const A = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const mgr = { 'x-test-roles': 'marketing_manager' };
const row = (n: number) => ({ id: `4f2b8c1e-5d4a-4e9b-9c7a-${String(n).padStart(12, '0')}`, actor_name: 'Pat', action: 'rating', diff: { from: 0, to: 4 }, created_at: '2026-12-01T00:00:00Z', cursor_ts: `2026-12-01 00:00:0${n}+00` });

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [] });
});

describe('GET /assets/:id/activity', () => {
  it('needs the marketing team, answers a preflight, and 404s a bad id', async () => {
    expect((await request(app).get(`/assets/${A}/activity`).set('x-test-roles', 'volunteer')).status).toBe(403);
    expect((await request(app).options(`/assets/${A}/activity`)).status).toBe(204);
    expect((await request(app).get('/assets/nope/activity').set(mgr)).status).toBe(404);
  });

  it('returns newest first, names only (no actor id), and a cursor when there is more', async () => {
    mockQuery.mockResolvedValue({ rows: [row(3), row(2), row(1)] });
    const res = await request(app).get(`/assets/${A}/activity?limit=2`).set(mgr);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].cursor_ts).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('actor_oid');
    expect(mockQuery.mock.calls[0][0]).toContain('ORDER BY created_at DESC, id DESC');
    expect(mockQuery.mock.calls[0][1]).toEqual([A, 3]);
    expect(res.body.next_cursor).toEqual(expect.any(String));

    mockQuery.mockClear();
    mockQuery.mockResolvedValue({ rows: [row(1)] });
    const next = await request(app).get(`/assets/${A}/activity?limit=2&cursor=${res.body.next_cursor}`).set(mgr);
    expect(next.body.next_cursor).toBeNull();
    expect(mockQuery.mock.calls[0][0]).toContain('(created_at, id) < ($2::timestamptz, $3::uuid)');
    expect(mockQuery.mock.calls[0][1].slice(0, 2)).toEqual([A, '2026-12-01 00:00:02+00']);
  });

  it('refuses a junk cursor and caps the page at 50', async () => {
    expect((await request(app).get(`/assets/${A}/activity?cursor=junk`).set(mgr)).status).toBe(400);
    await request(app).get(`/assets/${A}/activity?limit=9999`).set(mgr);
    expect(mockQuery.mock.calls[0][1]).toEqual([A, 51]);
  });
});
