import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({ S3Client: class { send = jest.fn(); }, DeleteObjectCommand: class {} }));
jest.mock('@aws-sdk/client-eventbridge', () => ({ EventBridgeClient: class { send = jest.fn(); }, PutEventsCommand: class {} }));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'u', roles: ['marketing_manager'] };
    next();
  },
}));
jest.mock('../src/view-url', () => ({ viewUrl: async (k?: string | null) => (k ? `https://cdn/${k}` : null) }));

import { assetsRouter } from '../src/routes/assets';
import { decodeCursor, encodeCursor } from '../src/cursor';

const app = express();
app.use('/assets', assetsRouter);

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// A fake table sorted like the database: sort time, then id, both descending.
type R = { id: string; storage_key: string; cursor_ts: string };
const table: R[] = [];
const seed = (times: string[]) => {
  table.length = 0;
  times.forEach((t, i) => table.push({ id: uuid(i + 1), storage_key: `k${i + 1}`, cursor_ts: t }));
  table.sort((a, b) => (a.cursor_ts === b.cursor_ts ? (a.id < b.id ? 1 : -1) : a.cursor_ts < b.cursor_ts ? 1 : -1));
};

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (sql: string, p: unknown[]) => {
    if (sql.includes('asset_thumbs')) return { rows: [] };
    const limit = p[p.length - 1] as number;
    let rows = table;
    if (sql.includes('::timestamptz')) {
      const [t, id] = [p[p.length - 3] as string, p[p.length - 2] as string];
      rows = table.filter((r) => r.cursor_ts < t || (r.cursor_ts === t && r.id < id));
    }
    return { rows: rows.slice(0, limit) };
  });
});

const walk = async (qs = 'date_by=taken&limit=2') => {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res: any = await request(app).get(`/assets?${qs}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.status).toBe(200);
    ids.push(...res.body.data.map((r: any) => r.id));
    cursor = res.body.next_cursor;
    pages++;
  } while (cursor && pages < 20);
  return { ids, pages };
};

describe('GET /assets keyset paging', () => {
  it('walks every row once when many rows share one sort_at', async () => {
    seed(Array(5).fill('2026-11-01 10:00:00+00'));
    const { ids } = await walk();
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(ids).toEqual(table.map((r) => r.id));
  });

  it('keeps microseconds in the cursor so close rows are not skipped', async () => {
    seed(['2026-11-01 10:00:00.000003+00', '2026-11-01 10:00:00.000002+00', '2026-11-01 10:00:00.000001+00']);
    const { ids } = await walk('date_by=taken&limit=1');
    expect(ids).toEqual(table.map((r) => r.id));
  });

  it('last page has next_cursor null, and an exact fit does not invent a page', async () => {
    seed(['2026-11-03 00:00:00+00', '2026-11-02 00:00:00+00']);
    const res = await request(app).get('/assets?date_by=taken&limit=2');
    expect(res.body.data).toHaveLength(2);
    expect(res.body.next_cursor).toBeNull();
  });

  it('an empty list returns no rows and no cursor', async () => {
    seed([]);
    const res = await request(app).get('/assets?date_by=taken');
    expect(res.body).toEqual({ data: [], next_cursor: null });
  });

  it('no per-page COUNT and no total in the response', async () => {
    seed(['2026-11-03 00:00:00+00']);
    const res = await request(app).get('/assets?date_by=taken');
    expect(mockQuery.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('COUNT');
    expect(res.body).not.toHaveProperty('total');
  });

  it('taken mode orders by sort_at and skips rows with no sort_at yet', async () => {
    seed(['2026-11-03 00:00:00+00']);
    await request(app).get('/assets?date_by=taken');
    const sql = String(mockQuery.mock.calls[0][0]);
    expect(sql).toContain('ORDER BY sort_at DESC, id DESC');
    expect(sql).toContain('sort_at IS NOT NULL');
    expect(sql).not.toContain('SELECT *');
  });

  it('added mode orders by created_at and id', async () => {
    seed(['2026-11-03 00:00:00+00']);
    await request(app).get('/assets?date_by=added');
    expect(String(mockQuery.mock.calls[0][0])).toContain('ORDER BY created_at DESC, id DESC');
  });

  it('cursor values go in as parameters, never in the SQL text', async () => {
    seed(['2026-11-03 00:00:00+00', '2026-11-02 00:00:00+00']);
    const first = await request(app).get('/assets?date_by=taken&limit=1');
    await request(app).get(`/assets?date_by=taken&limit=1&cursor=${first.body.next_cursor}`);
    const [sql, p] = mockQuery.mock.calls.filter((c) => !String(c[0]).includes('asset_thumbs')).pop()!;
    expect(String(sql)).toContain('(sort_at, id) < ($1::timestamptz, $2::uuid)');
    expect(String(sql)).not.toContain('2026-11-03');
    expect(p[0]).toBe('2026-11-03 00:00:00+00');
  });

  it('refuses a made-up cursor, or one from the other sort order', async () => {
    seed([]);
    expect((await request(app).get('/assets?cursor=abc')).status).toBe(400);
    const c = encodeCursor({ m: 'added', t: '2026-11-03 00:00:00+00', id: uuid(1) });
    expect((await request(app).get(`/assets?date_by=taken&cursor=${c}`)).status).toBe(400);
    const evil = Buffer.from(JSON.stringify({ v: 1, m: 'taken', t: "x'); --", id: uuid(1) })).toString('base64url');
    expect((await request(app).get(`/assets?date_by=taken&cursor=${evil}`)).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('old portal: offset still works and still returns total', async () => {
    mockQuery.mockImplementation(async (sql: string) => (sql.includes('COUNT(*)') ? { rows: [{ total: '7' }] } : { rows: [] }));
    const res = await request(app).get('/assets?offset=48&limit=48');
    expect(res.body.total).toBe(7);
    expect(String(mockQuery.mock.calls[0][0])).toContain('OFFSET');
  });
});

describe('cursor encoding', () => {
  it('round-trips', () => {
    const c = { m: 'taken' as const, t: '2026-11-01 10:00:00.123456+00', id: uuid(9) };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
  it('rejects junk', () => {
    expect(decodeCursor('%%%')).toBeNull();
    expect(decodeCursor(Buffer.from('{"v":2}').toString('base64url'))).toBeNull();
  });
});
