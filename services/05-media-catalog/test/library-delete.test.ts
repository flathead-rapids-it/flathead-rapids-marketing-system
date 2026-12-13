import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';
process.env.AWS_S3_ASSETS_BUCKET = 'library';

const mockQuery = jest.fn();
const mockEbSend = jest.fn();
const mockS3Send = jest.fn();
let roles: string[] = ['marketing_manager'];

jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = (...a: unknown[]) => mockS3Send(...a); },
  DeleteObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('../src/view-url', () => ({ viewUrl: async () => 'https://view.example/x' }));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
// Same rule as the real middleware: the role is needed, and admin always passes.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, need?: string) => (req: any, res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles };
    if (need && !roles.includes(need) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));

import { assetsRouter } from '../src/routes/assets';

const app = express();
app.use(express.json());
app.use('/assets', assetsRouter);

const ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const KEY = 'assets/quarantine/photo.jpg';
let blockers: any[];
let row: any;

const sqlOf = (re: RegExp) => mockQuery.mock.calls.filter((c) => re.test(String(c[0])));
const events = () => mockEbSend.mock.calls.map((c) => c[0].input.Entries[0].DetailType);

beforeEach(() => {
  jest.resetAllMocks();
  roles = ['marketing_manager'];
  blockers = [];
  row = { id: ID, storage_key: KEY, status: 'deleted', metadata: {} };
  mockEbSend.mockResolvedValue({});
  mockS3Send.mockResolvedValue({});
  mockQuery.mockImplementation(async (q: string) => {
    if (q.includes('FROM media_items')) return { rows: blockers };
    if (q.includes('COUNT(*)')) return { rows: [{ total: '0' }] };
    if (q.startsWith('UPDATE media_assets SET status = \'deleted\'')) return { rows: [{ id: ID }] };
    if (q.startsWith('UPDATE media_assets SET status = \'active\'')) return { rows: [{ id: ID, storage_key: KEY }] };
    if (q.startsWith('SELECT id, storage_key')) return { rows: row ? [row] : [] };
    return { rows: [] };
  });
});

describe('DELETE /assets/:id (hide)', () => {
  it('hides the photo, records it, and sends catalog.asset.deleted', async () => {
    const res = await request(app).delete(`/assets/${ID}`);
    expect(res.status).toBe(204);
    expect(sqlOf(/status = 'deleted'/)).toHaveLength(1);
    expect(sqlOf(/INSERT INTO events/)).toHaveLength(1);
    expect(events()).toEqual(['catalog.asset.deleted']);
    expect(mockS3Send).not.toHaveBeenCalled(); // the file stays until delete forever
  });

  it('deleting a keeper brings its hidden copies back first, so the picture does not vanish', async () => {
    const COPY = '9a9a9a9a-0000-4000-8000-000000000001';
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('FROM media_items')) return { rows: [] };
      if (q.startsWith('UPDATE asset_dup_links')) return { rows: [{ asset_id: COPY }] };
      if (q.startsWith("UPDATE media_assets SET status = 'deleted'")) return { rows: [{ id: ID }] };
      return { rows: [] };
    });
    const res = await request(app).delete(`/assets/${ID}`);
    expect(res.status).toBe(204);
    const order = mockQuery.mock.calls.map((c) => String(c[0]));
    const back = order.findIndex((q) => q.startsWith('UPDATE asset_dup_links'));
    const del = order.findIndex((q) => q.startsWith("UPDATE media_assets SET status = 'deleted'"));
    expect(back).toBeGreaterThanOrEqual(0);
    expect(back).toBeLessThan(del);
    expect(order[back]).toContain("state = 'undone'");
    expect(order[back]).toContain("keeper_id = $1 AND state = 'hidden'");
  });

  it('if bringing the copies back fails, nothing is deleted', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('FROM media_items')) return { rows: [] };
      if (q.startsWith('UPDATE asset_dup_links')) throw new Error('db down');
      return { rows: [{ id: ID }] };
    });
    const res = await request(app).delete(`/assets/${ID}`);
    expect(res.status).toBe(500);
    expect(sqlOf(/status = 'deleted'/)).toHaveLength(0);
  });

  it('is refused for a volunteer', async () => {
    roles = ['volunteer'];
    expect((await request(app).delete(`/assets/${ID}`)).status).toBe(403);
    expect(sqlOf(/UPDATE/)).toHaveLength(0);
  });

  it.each(['pending_approval', 'approved'])('409 when a %s post uses it, and nothing changes', async (status) => {
    blockers = [{ id: 'c1', name: 'Fall sign-ups', status }];
    const res = await request(app).delete(`/assets/${ID}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ASSET_IN_USE');
    expect(res.body.message).toContain('Fall sign-ups');
    expect(sqlOf(/UPDATE/)).toHaveLength(0);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('the guard only counts waiting and approved posts (posted, rejected and draft do not block)', async () => {
    await request(app).delete(`/assets/${ID}`);
    const q = String(sqlOf(/FROM media_items/)[0][0]);
    expect(q).toContain("('pending_approval', 'approved')");
    expect(q).not.toMatch(/posted|draft/);
  });

  it('the same guard also counts media items of an objective that wait for approval or are approved', async () => {
    await request(app).delete(`/assets/${ID}`);
    const q = String(sqlOf(/FROM media_items/)[0][0]);
    expect(q).toMatch(/FROM media_items i[\s\S]*JOIN media_item_assets/);
    expect(q).toContain("i.state IN ('pending_approval', 'approved')");
    expect(q).not.toMatch(/\bcampaigns?\b|campaign_assets/); // the old tables are dropped
  });

  it('404 for a bad id without touching the database', async () => {
    expect((await request(app).delete('/assets/nope')).status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('GET /assets?status=deleted (Hidden list)', () => {
  it('admin sees hidden, not-purged photos', async () => {
    roles = ['admin'];
    const res = await request(app).get('/assets').query({ status: 'deleted' });
    expect(res.status).toBe(200);
    const q = String(mockQuery.mock.calls[0][0]);
    expect(q).toContain("status = 'deleted'");
    expect(q).toContain("metadata->>'purged_at' IS NULL");
  });

  it('a manager gets 403', async () => {
    expect((await request(app).get('/assets').query({ status: 'deleted' })).status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('the normal list shows active photos only', async () => {
    await request(app).get('/assets');
    expect(String(mockQuery.mock.calls[0][0])).toContain("status = 'active'");
  });
});

describe('POST /assets/:id/restore', () => {
  it('admin restores a hidden photo', async () => {
    roles = ['admin'];
    const res = await request(app).post(`/assets/${ID}/restore`);
    expect(res.status).toBe(200);
    const q = String(sqlOf(/status = 'active'/)[0][0]);
    expect(q).toContain("status = 'deleted'");
    expect(q).toContain("purged_at' IS NULL"); // a purged photo cannot come back
    expect(sqlOf(/INSERT INTO events/)).toHaveLength(1);
  });

  it('a manager gets 403', async () => {
    expect((await request(app).post(`/assets/${ID}/restore`)).status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('404 when nothing is hidden with that id', async () => {
    roles = ['admin'];
    mockQuery.mockResolvedValue({ rows: [] });
    expect((await request(app).post(`/assets/${ID}/restore`)).status).toBe(404);
  });
});

describe('POST /assets/:id/purge (delete forever)', () => {
  const purge = (body: unknown = { confirm: 'DELETE' }) => request(app).post(`/assets/${ID}/purge`).send(body as object);

  it('admin: deletes the library file, marks the row, sends catalog.asset.purged', async () => {
    roles = ['admin'];
    const res = await purge();
    expect(res.status).toBe(204);
    expect(mockS3Send.mock.calls[0][0].input).toEqual({ Bucket: 'library', Key: KEY });
    const upd = sqlOf(/SET metadata/)[0];
    expect(JSON.parse(upd[1][0]).purged_at).toBeTruthy();
    expect(events()).toEqual(['catalog.asset.purged']);
  });

  it('a manager gets 403 and nothing is deleted', async () => {
    expect((await purge()).status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('needs the typed confirm', async () => {
    roles = ['admin'];
    expect((await purge({})).status).toBe(400);
    expect((await purge({ confirm: 'delete' })).status).toBe(400);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('409 when the photo was not hidden first', async () => {
    roles = ['admin'];
    row.status = 'active';
    const res = await purge();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_HIDDEN');
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it('409 when a live campaign uses it', async () => {
    roles = ['admin'];
    blockers = [{ id: 'c1', name: 'Spring', status: 'approved' }];
    expect((await purge()).status).toBe(409);
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('repeat is safe: no second purge mark, but the file delete and the event are redone', async () => {
    roles = ['admin'];
    row.metadata = { purged_at: '2026-01-01T00:00:00.000Z' };
    expect((await purge()).status).toBe(204);
    expect(sqlOf(/SET metadata/)).toHaveLength(0);
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    expect(events()).toEqual(['catalog.asset.purged']);
  });

  it('if the file delete fails, the row is not marked and no event is sent', async () => {
    roles = ['admin'];
    mockS3Send.mockRejectedValue(new Error('boom'));
    const res = await purge();
    expect(res.status).toBe(502);
    expect(sqlOf(/SET metadata/)).toHaveLength(0);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('404 for an unknown photo', async () => {
    roles = ['admin'];
    row = undefined;
    expect((await purge()).status).toBe(404);
  });
});
