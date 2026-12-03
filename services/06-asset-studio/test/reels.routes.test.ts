import express from 'express';
import request from 'supertest';
import { createReelsRouter } from '../src/routes/reels';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const ID = '11111111-2222-4333-8444-555555555555';
const ID2 = '22222222-3333-4444-8555-666666666666';
const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const V1 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const MGR = { 'x-test-roles': 'marketing_manager' };

let asset: any;
let variant: any;
let reel: any;
let inserts: any[];
let updates: any[];
let published: string[];
let publishFails: boolean;
let listRows: any[] | null;
let listArgs: { sql: string; params: any[] } | null;
let users: any[];
let s3Calls: string[];
let s3Fail: string | null;
let order: string[];

const app = () => {
  const a = express();
  a.use(express.json());
  a.use(
    createReelsRouter({
      bucket: 'b',
      s3: {
        send: async (cmd: any) => {
          const key = cmd.input.Key;
          order.push(`s3:${key}`);
          s3Calls.push(key);
          if (s3Fail && key.endsWith(s3Fail)) throw new Error('s3 down');
          return {};
        },
      } as any,
      auth: { tenantId: 't', clientId: 'c' },
      sign: async (_b, key, secs) => `https://signed/${key}?s=${secs}`,
      publish: async (id) => {
        if (publishFails) throw new Error('bus down');
        published.push(id);
      },
      db: {
        query: async (sql: string, params: any[] = []) => {
          if (sql.startsWith('INSERT INTO reel_renders')) {
            inserts.push(params);
            return { rows: [{ id: ID, kind: params[0], spec: JSON.parse(params[1]), status: 'pending', created_by: params[2], storage_key: null, size_bytes: null }] };
          }
          if (sql.startsWith('DELETE FROM reel_renders')) return void order.push('db:delete') ?? { rows: [] };
          if (sql.includes('FROM campaign_reels')) return { rows: users };
          if (sql.includes('cursor_ts')) return void (listArgs = { sql, params }) ?? { rows: listRows ?? (reel ? [reel] : []) };
          if (sql.startsWith('UPDATE reel_renders')) return void updates.push(params) ?? { rows: [] };
          if (sql.includes('FROM reel_renders')) return { rows: reel ? [reel] : [] };
          if (sql.includes('FROM asset_variants')) return { rows: variant ? [variant] : [] };
          if (sql.includes('FROM media_assets') && sql.includes('media_type')) return { rows: asset ? [asset] : [] };
          if (sql.includes('FROM media_assets')) return { rows: [{ id: ASSET }] };
          return { rows: [] };
        },
      },
    })
  );
  return a;
};

const videoBody = { kind: 'video', spec: { asset_id: ASSET, start_ms: 0, end_ms: 10000, crop: { x: 0, y: 0, w: 1080, h: 1920 } } };
const showBody = { kind: 'slideshow', spec: { photos: [V1, V1, V1].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'pan', fade_ms: 500 } };

beforeEach(() => {
  asset = { media_type: 'video', size_bytes: '1000' };
  variant = { asset_id: ASSET, preset: 'story', status: 'complete' };
  reel = { id: ID, kind: 'video', spec: {}, status: 'complete', storage_key: `reels/${ID}.mp4`, poster_key: `reels/${ID}.jpg`, width: 1080, height: 1920, duration_ms: 10000, size_bytes: '5000000' };
  listRows = null; listArgs = null; users = []; s3Calls = []; s3Fail = null; order = [];
  inserts = []; updates = []; published = []; publishFails = false;
});

describe('POST /reels', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).post('/reels').send(videoBody)).status).toBe(403);
    expect((await request(app()).post('/reels').set({ 'x-test-roles': 'viewer' }).send(videoBody)).status).toBe(403);
  });
  it('saves a pending video row, starts the render, answers 202 without storage keys', async () => {
    const res = await request(app()).post('/reels').set(MGR).send(videoBody);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ id: ID, kind: 'video', status: 'pending', created_by: 'u1' });
    expect(res.body.data).not.toHaveProperty('storage_key');
    expect(inserts[0][0]).toBe('video');
    expect(published).toEqual([ID]);
  });
  it('accepts a slideshow of story post images', async () => {
    const res = await request(app()).post('/reels').set(MGR).send(showBody);
    expect(res.status).toBe(202);
    expect(JSON.parse(inserts[0][1]).motion).toBe('pan');
  });
  it.each([
    ['a bad body', { kind: 'video', spec: { ...videoBody.spec, end_ms: 1000 } }, 400],
    ['no kind', {}, 400],
  ])('400 for %s', async (_n, body, status) => {
    const res = await request(app()).post('/reels').set(MGR).send(body);
    expect(res.status).toBe(status);
    expect(inserts).toHaveLength(0);
    expect(published).toHaveLength(0);
  });
  it('404 for a missing video, 422 for a photo or a too-large video', async () => {
    asset = undefined;
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).status).toBe(404);
    asset = { media_type: 'photo', size_bytes: '1' };
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).status).toBe(422);
    asset = { media_type: 'video', size_bytes: '1600000000' };
    expect((await request(app()).post('/reels').set(MGR).send(videoBody)).body.code).toBe('TOO_LARGE');
  });
  it('422 when a photo has no complete story post image, 404 when it does not exist', async () => {
    variant = { ...variant, preset: 'square' };
    expect((await request(app()).post('/reels').set(MGR).send(showBody)).status).toBe(422);
    variant = undefined;
    expect((await request(app()).post('/reels').set(MGR).send(showBody)).status).toBe(404);
  });
  it('if the render cannot be started the row is marked failed and the caller gets 502', async () => {
    publishFails = true;
    const res = await request(app()).post('/reels').set(MGR).send(videoBody);
    expect(res.status).toBe(502);
    expect(updates[0]).toEqual([ID, 'Could not start the render']);
  });
});

describe('GET /reels/:id', () => {
  it('returns the row', async () => {
    const res = await request(app()).get(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: ID, status: 'complete', size_bytes: 5000000 });
    expect(res.body.data).not.toHaveProperty('poster_key');
  });
  it('404 for a bad or unknown id', async () => {
    expect((await request(app()).get('/reels/nope').set(MGR)).status).toBe(404);
    reel = undefined;
    expect((await request(app()).get(`/reels/${ID}`).set(MGR)).status).toBe(404);
  });
});

describe('GET /reels/:id/view-url', () => {
  it('signs the video and its poster for one hour', async () => {
    const res = await request(app()).get(`/reels/${ID}/view-url`).set(MGR);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      url: `https://signed/reels/${ID}.mp4?s=3600`,
      poster_url: `https://signed/reels/${ID}.jpg?s=3600`,
      expires_in: 3600, width: 1080, height: 1920, duration_ms: 10000, mime_type: 'video/mp4',
    });
  });
  it('null poster when there is none, 409 until complete', async () => {
    reel.poster_key = null;
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).body.poster_url).toBeNull();
    reel.status = 'processing';
    expect((await request(app()).get(`/reels/${ID}/view-url`).set(MGR)).status).toBe(409);
  });
  it('needs the role', async () => {
    expect((await request(app()).get(`/reels/${ID}/view-url`)).status).toBe(403);
  });
});

describe('GET /reels', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).get('/reels')).status).toBe(403);
  });
  it('lists a short summary: no spec, no storage keys, a poster link only when complete', async () => {
    listRows = [
      { id: ID, kind: 'slideshow', status: 'failed', error: 'x', created_by: 'u1', created_at: 'T', duration_ms: null, spec: { secret: 1 }, storage_key: 'reels/a.mp4', poster_key: 'reels/a.jpg', cursor_ts: 'C' },
      { id: ID2, kind: 'video', status: 'complete', error: null, created_by: 'u1', created_at: 'T', duration_ms: 9000, poster_key: 'reels/b.jpg', cursor_ts: 'C' },
    ];
    const res = await request(app()).get('/reels?limit=500').set(MGR);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: ID, kind: 'slideshow', status: 'failed', error: 'x', created_by: 'u1', created_at: 'T', duration_ms: null, poster_url: null },
      { id: ID2, kind: 'video', status: 'complete', error: null, created_by: 'u1', created_at: 'T', duration_ms: 9000, poster_url: 'https://signed/reels/b.jpg?s=3600' },
    ]);
    expect(res.body.next_cursor).toBeNull();
    expect(listArgs!.params).toEqual([51]);
  });
  it('pages: asks for one extra row, hands back a cursor, and reads it on the next call', async () => {
    listRows = [1, 2, 3].map((n) => ({ id: ID, kind: 'video', status: 'complete', error: null, created_by: 'u', created_at: 'T', duration_ms: 1, poster_key: null, cursor_ts: `2026-12-0${n} 10:00:00.123456+00` }));
    const first = await request(app()).get('/reels?limit=2').set(MGR);
    expect(listArgs!.params).toEqual([3]);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.next_cursor).toBe(`2026-12-02 10:00:00.123456+00_${ID}`);
    await request(app()).get('/reels').query({ limit: 2, before: first.body.next_cursor }).set(MGR);
    expect(listArgs!.params).toEqual([3, '2026-12-02 10:00:00.123456+00', ID]);
    expect(listArgs!.sql).toContain('(created_at, id) < ($2::timestamptz, $3::uuid)');
  });
  it('400 for a cursor that is not one', async () => {
    expect((await request(app()).get('/reels?before=x%27%3Bdrop').set(MGR)).status).toBe(400);
  });
});

describe('DELETE /reels/:id', () => {
  it('needs the marketing role', async () => {
    expect((await request(app()).delete(`/reels/${ID}`)).status).toBe(403);
  });
  it('removes the video, the poster, then the row', async () => {
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(204);
    expect(order).toEqual([`s3:reels/${ID}.mp4`, `s3:reels/${ID}.jpg`, 'db:delete']);
  });
  it('404 for a bad or unknown id, and nothing is touched', async () => {
    expect((await request(app()).delete('/reels/nope').set(MGR)).status).toBe(404);
    reel = null;
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(404);
    expect(order).toEqual([]);
  });
  it('409 while it renders, but a stuck one can go', async () => {
    reel = { ...reel, status: 'processing', updated_at: new Date().toISOString() };
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('REEL_RENDERING');
    expect(order).toEqual([]);
    reel = { ...reel, updated_at: new Date(Date.now() - 30 * 60_000).toISOString() };
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
  });
  it('409 when a campaign uses it, naming the campaign, and nothing is deleted', async () => {
    users = [{ name: 'Summer Reel', status: 'scheduled' }];
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('REEL_IN_USE');
    expect(res.body.message).toContain('Summer Reel: scheduled');
    expect(order).toEqual([]);
  });
  it('keeps the row when a file delete fails, so no row points at a missing file', async () => {
    s3Fail = '.jpg';
    const res = await request(app()).delete(`/reels/${ID}`).set(MGR);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('DELETE_FAILED');
    expect(order).not.toContain('db:delete');
    s3Fail = null;
    expect((await request(app()).delete(`/reels/${ID}`).set(MGR)).status).toBe(204);
  });
});
