import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_S3_ASSETS_BUCKET = 'library';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = jest.fn(); },
  DeleteObjectCommand: class { constructor(public input: unknown) {} },
  GetObjectCommand: class { constructor(public input: any) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: async (_c: unknown, cmd: any, opts: any) =>
    `https://signed/${cmd.input.Bucket}/${cmd.input.Key}?ttl=${opts.expiresIn}`,
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = jest.fn(); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
// Same rule as the real middleware: the named role, or admin, passes.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

import { assetsRouter } from '../src/routes/assets';

const app = express();
app.use(express.json());
app.use('/assets', assetsRouter);

const row = { id: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f', storage_key: 'assets/uploads/s/f/a.jpg', media_type: 'photo' };

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (q: string) => {
    if (q.includes('COUNT(*)')) return { rows: [{ total: '1' }] };
    return { rows: [row] };
  });
});

describe('only the marketing team may browse the library', () => {
  it.each([
    ['a volunteer', 'volunteer', 403],
    ['no role', '', 403],
    ['a marketing manager', 'marketing_manager', 200],
    ['an admin', 'admin', 200],
  ])('%s gets %s', async (_who, roles, status) => {
    expect((await request(app).get('/assets').set('x-test-roles', roles)).status).toBe(status);
    expect((await request(app).get('/assets/3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f').set('x-test-roles', roles)).status).toBe(status);
  });
});

describe('view links', () => {
  it('each listed asset has a short-lived link to the library file', async () => {
    const res = await request(app).get('/assets').set('x-test-roles', 'marketing_manager');
    expect(res.body.data[0].view_url).toBe('https://signed/library/assets/uploads/s/f/a.jpg?ttl=900');
  });

  it('a single asset has one too', async () => {
    const res = await request(app).get('/assets/3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f').set('x-test-roles', 'marketing_manager');
    expect(res.body.view_url).toContain('https://signed/library/');
  });
});

describe('thumbnails', () => {
  const get = () => request(app).get('/assets').set('x-test-roles', 'marketing_manager');

  it('thumb_url is a signed link when a thumb row exists, and view_url stays', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('COUNT(*)')) return { rows: [{ total: '1' }] };
      if (q.includes('FROM asset_thumbs')) return { rows: [{ asset_id: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f', storage_key: 'thumbs/a1.jpg' }] };
      return { rows: [row] };
    });
    const res = await get();
    expect(res.body.data[0].thumb_url).toBe('https://signed/library/thumbs/a1.jpg?ttl=900');
    expect(res.body.data[0].view_url).toContain('assets/uploads');
  });

  it('thumb_url is null when there is no thumb row', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('COUNT(*)')) return { rows: [{ total: '1' }] };
      if (q.includes('FROM asset_thumbs')) return { rows: [] };
      return { rows: [row] };
    });
    expect((await get()).body.data[0].thumb_url).toBeNull();
    expect((await request(app).get('/assets/3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f').set('x-test-roles', 'marketing_manager')).body.thumb_url).toBeNull();
  });

  it('the list still works when the thumb table is missing or not granted', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('COUNT(*)')) return { rows: [{ total: '1' }] };
      if (q.includes('FROM asset_thumbs')) throw new Error('relation "asset_thumbs" does not exist');
      return { rows: [row] };
    });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data[0].thumb_url).toBeNull();
    expect(res.body.data[0].view_url).toBeTruthy();
    expect(spy).toHaveBeenCalled();
  });
});

describe('video playback copy', () => {
  const video = { id: 'v1', storage_key: 'assets/uploads/s/f/v.mov', media_type: 'video' };
  const get = () => request(app).get('/assets').set('x-test-roles', 'marketing_manager');
  const withRows = (playbackRows: any[] | Error) =>
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('COUNT(*)')) return { rows: [{ total: '2' }] };
      if (q.includes('FROM asset_playback')) {
        if (playbackRows instanceof Error) throw playbackRows;
        return { rows: playbackRows };
      }
      if (q.includes('FROM asset_thumbs')) return { rows: [] };
      return { rows: [video, row] };
    });

  it('view_url is the playback copy, with a poster, when one exists; photos are untouched', async () => {
    withRows([{ asset_id: 'v1', playback_key: 'playback/v1.mp4', poster_key: 'posters/v1.jpg' }]);
    const [v, p] = (await get()).body.data;
    expect(v.view_url).toBe('https://signed/library/playback/v1.mp4?ttl=900');
    expect(v.poster_url).toBe('https://signed/library/posters/v1.jpg?ttl=900');
    expect(v.playback_ready).toBe(true);
    expect(p.view_url).toContain('assets/uploads/s/f/a.jpg');
    expect(p.playback_ready).toBeUndefined();
  });

  it('an old video with no copy still plays the original', async () => {
    withRows([]);
    const v = (await get()).body.data[0];
    expect(v.view_url).toContain('assets/uploads/s/f/v.mov');
    expect(v.playback_ready).toBeUndefined();
  });

  it('a copy without a poster has poster_url null; a missing table falls back to the original', async () => {
    withRows([{ asset_id: 'v1', playback_key: 'playback/v1.mp4', poster_key: null }]);
    expect((await get()).body.data[0].poster_url).toBeNull();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    withRows(new Error('relation "asset_playback" does not exist'));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data[0].view_url).toContain('v.mov');
    spy.mockRestore();
  });

  it('asks the playback table only when the page has a video', async () => {
    mockQuery.mockClear();
    await get();
    expect(mockQuery.mock.calls.some(([q]) => String(q).includes('asset_playback'))).toBe(false);
  });
});

describe('filters', () => {
  const get = (qs: string) => request(app).get(`/assets?${qs}`).set('x-test-roles', 'marketing_manager');

  it('filters by upload date', async () => {
    await get('date_from=2026-11-01&date_to=2026-12-01');
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/created_at >= \$1 AND created_at < \$2|created_at >= \$\d+.*created_at < \$\d+/);
    expect(params).toContain('2026-11-01T00:00:00.000Z');
    expect(params).toContain('2026-12-01T00:00:00.000Z');
  });

  it('filters and sorts by the date taken when asked', async () => {
    await get('date_by=taken&date_from=2026-11-01');
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/captured_at >= \$\d+/);
    expect(sql).toMatch(/ORDER BY sort_at DESC, id DESC/);
  });

  it('rejects any other date_by', async () => {
    expect((await get('date_by=created_at;drop')).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('rejects a bad date', async () => {
    expect((await get('date_from=yesterday-ish')).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('caps the page size at 100', async () => {
    await get('limit=5000');
    const params = mockQuery.mock.calls[0][1] as unknown[];
    expect(params[params.length - 1]).toBe(101); // one extra row tells us whether there is a next page
  });
});
