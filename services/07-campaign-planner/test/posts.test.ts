import express from 'express';
import request from 'supertest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

jest.mock('@frys/auth-middleware', () => ({
  ...jest.requireActual('@frys/auth-middleware'),
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = {
      oid: String(req.headers['x-test-oid'] ?? '00000000-0000-4000-8000-0000000000aa'),
      roles: String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean),
    };
    next();
  },
}));

import { createCampaignsRouter } from '../src/routes/campaigns';
import type { PublisherClient, ReelViewUrl, StudioClient } from '../src/clients';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const VARIANT2 = '22222222-2222-4222-8222-222222222222';
const WIDE = '33333333-3333-4333-8333-333333333333';
const RENDER = '66666666-6666-4666-8666-666666666666';
const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000bb';
const NOPE = '99999999-9999-4999-8999-999999999999';

const studio: StudioClient = {
  async viewUrl(id) {
    return id === WIDE
      ? { ok: true, url: 'https://img.example/w.jpg', storage_key: 'variants/w.jpg', width: 3000, height: 1000 }
      : { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/${id}.jpg`, width: 1080, height: 1080 };
  },
  async reelViewUrl(id): Promise<ReelViewUrl> {
    return { ok: true, url: `https://reel.example/${id}.mp4`, storage_key: `reels/${id}.mp4`, width: 1080, height: 1920, duration_ms: 15000 };
  },
};
const publisher: PublisherClient = { publish: async () => ({ status: 200, body: {} as any }) };

let pg: PGlite;
let app: express.Express;
let broken = false;
const db = {
  query: (text: string, params?: unknown[]) => {
    if (broken && /campaign_post/.test(text)) return Promise.reject(new Error('posts tables are down'));
    return pg.query(text, params as any[]) as Promise<any>;
  },
};

beforeAll(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' } }));
});
afterAll(() => pg.close());
beforeEach(() => {
  broken = false;
  delete process.env.POSTS_READ_V2;
});
afterEach(() => jest.restoreAllMocks());

const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, roles = 'marketing_manager', oid = MANAGER) => {
  const r = request(app)[method](`/campaigns${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles).set('x-test-oid', oid);
  return body ? r.send(body) : r;
};
const input = { name: 'C', objective: 'awareness', media_type: 'free', flight_start: '2026-12-01', flight_end: '2026-12-31', goal_metric: 'reach', goal_value: 1, caption: 'Hi', targets: ['facebook', 'instagram'] };
const mk = async (extra: object = {}): Promise<string> => {
  const res = await call('post', '', { ...input, ...extra });
  expect(res.status).toBe(201);
  return res.body.id;
};
const rows = async (sql: string, p: unknown[]) => (await pg.query<any>(sql, p)).rows;

describe('preflight', () => {
  it.each([
    '/', `/${NOPE}/posts`, `/${NOPE}/posts/${NOPE}`, `/${NOPE}/posts/${NOPE}/assets`, `/${NOPE}/posts/${NOPE}/assets/${NOPE}`, `/${NOPE}/posts/${NOPE}/reel`,
  ])('OPTIONS %s answers 204 with no sign-in', async (path) => {
    const res = await request(app).options(`/campaigns${path === '/' ? '' : path}`);
    expect(res.status).toBe(204);
  });
  it('a post route still needs sign-in', async () => {
    expect((await request(app).get(`/campaigns/${NOPE}/posts`)).status).toBe(401);
  });
});

describe('dual write of the legacy post (id = campaign id)', () => {
  it('create, caption change, photo add and remove are mirrored', async () => {
    const id = await mk();
    expect((await rows('SELECT kind, caption, channels, state FROM campaign_posts WHERE id = $1', [id]))[0]).toEqual({ kind: 'image', caption: 'Hi', channels: ['facebook', 'instagram'], state: 'draft' });
    await call('patch', `/${id}`, { caption: 'New caption', targets: ['facebook'] });
    expect((await rows('SELECT caption, channels FROM campaign_posts WHERE id = $1', [id]))[0]).toEqual({ caption: 'New caption', channels: ['facebook'] });
    await call('post', `/${id}/assets`, { asset_variant_id: VARIANT, caption: 'a' });
    expect((await rows('SELECT asset_variant_id, caption FROM campaign_post_assets WHERE post_id = $1', [id]))).toEqual([{ asset_variant_id: VARIANT, caption: 'a' }]);
    await call('delete', `/${id}/assets/${VARIANT}`);
    expect(await rows('SELECT 1 FROM campaign_post_assets WHERE post_id = $1', [id])).toEqual([]);
  });

  it('a reel campaign mirrors its reel, and deleting the campaign removes the mirror but not other campaigns', async () => {
    const id = await mk({ post_kind: 'reel' });
    const keep = await mk();
    expect((await call('put', `/${id}/reel`, { render_id: RENDER })).status).toBe(200);
    expect((await rows('SELECT kind FROM campaign_posts WHERE id = $1', [id]))[0].kind).toBe('reel');
    expect((await rows('SELECT render_id FROM campaign_post_reels WHERE post_id = $1', [id]))[0].render_id).toBe(RENDER);
    expect((await call('delete', `/${id}`)).status).toBe(204);
    expect(await rows('SELECT 1 FROM campaign_posts WHERE id = $1', [id])).toEqual([]);
    expect(await rows('SELECT 1 FROM campaign_post_reels WHERE post_id = $1', [id])).toEqual([]);
    expect(await rows('SELECT 1 FROM campaign_posts WHERE id = $1', [keep])).toHaveLength(1);
  });

  it('a failed mirror never fails the legacy write, and the old tables stay the truth', async () => {
    broken = true;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await mk();
    expect((await call('post', `/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(201);
    expect(await rows('SELECT 1 FROM campaign_assets WHERE campaign_id = $1', [id])).toHaveLength(1);
    expect(await rows('SELECT 1 FROM campaign_posts WHERE id = $1', [id])).toHaveLength(0);
    broken = false;
    await call('patch', `/${id}`, { caption: 'again' });
    expect(await rows('SELECT 1 FROM campaign_post_assets WHERE post_id = $1', [id])).toHaveLength(1);
  });

  it('GET posts gives the same answer with POSTS_READ_V2 off and on, and the legacy post state follows the campaign', async () => {
    const id = await mk({ post_kind: 'reel' });
    await call('put', `/${id}/reel`, { render_id: RENDER, audio_id: '123', audio_volume: 70, video_volume: 30 });
    const off = (await call('get', `/${id}/posts`)).body;
    process.env.POSTS_READ_V2 = 'true';
    const on = (await call('get', `/${id}/posts`)).body;
    const noClock = (b: any) => ({ data: b.data.map(({ updated_at, ...p }: any) => p) }); // the copy is stamped when it is written
    expect(noClock(on)).toEqual(noClock(off));
    expect(off.data).toHaveLength(1);
    expect(off.data[0]).toMatchObject({ id, campaign_id: id, legacy: true, kind: 'reel', state: 'draft' });
    expect(off.data[0].reel).toMatchObject({ render_id: RENDER, audio_id: '123' });
    await pg.query(`UPDATE campaigns SET status = 'approved' WHERE id = $1`, [id]);
    expect((await call('get', `/${id}/posts/${id}`)).body.state).toBe('ready');
    process.env.POSTS_READ_V2 = 'false';
    expect((await call('get', `/${id}/posts/${id}`)).body.state).toBe('ready');
  });

  it('with the flag off the legacy post is read from the old tables even if the copy is stale', async () => {
    const id = await mk();
    await pg.query(`UPDATE campaign_posts SET caption = 'stale copy' WHERE id = $1`, [id]);
    expect((await call('get', `/${id}/posts/${id}`)).body.caption).toBe('Hi');
    process.env.POSTS_READ_V2 = 'true';
    expect((await call('get', `/${id}/posts/${id}`)).body.caption).toBe('stale copy');
  });

  it('photos of the legacy post have the same fields with the flag off and on (F1)', async () => {
    const id = await mk();
    await call('post', `/${id}/assets`, { asset_variant_id: VARIANT, caption: 'a' });
    const off = (await call('get', `/${id}/posts`)).body.data[0].assets;
    process.env.POSTS_READ_V2 = 'true';
    const on = (await call('get', `/${id}/posts`)).body.data[0].assets;
    expect(off).toHaveLength(1);
    expect(Object.keys(on[0]).sort()).toEqual(Object.keys(off[0]).sort());
    expect(on[0]).not.toHaveProperty('overlay');
    expect(on[0]).not.toHaveProperty('position');
  });
});

describe('extra posts', () => {
  it('create, list, change, add a photo, remove it and delete the post', async () => {
    const id = await mk();
    const made = await call('post', `/${id}/posts`, { kind: 'image', channels: ['instagram'], caption: 'Second', paid: true, paid_budget: 25 });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ campaign_id: id, legacy: false, kind: 'image', channels: ['instagram'], paid: true, paid_budget: 25, state: 'draft', composed_by: 'human' });
    const pid = made.body.id;
    expect(pid).not.toBe(id);
    expect((await call('get', `/${id}/posts`)).body.data.map((p: any) => p.id)).toEqual([id, pid]);
    expect((await call('patch', `/${id}/posts/${pid}`, { caption: 'Edited' })).body.caption).toBe('Edited');
    expect((await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: VARIANT })).status).toBe(201);
    expect((await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: VARIANT2 })).status).toBe(409);
    expect((await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: VARIANT })).status).toBe(201);
    expect((await call('get', `/${id}/posts/${pid}`)).body.assets).toHaveLength(1);
    expect((await call('delete', `/${id}/posts/${pid}/assets/${VARIANT}`)).status).toBe(204);
    expect((await call('delete', `/${id}/posts/${pid}/assets/${VARIANT}`)).status).toBe(404);
    expect((await call('delete', `/${id}/posts/${pid}`)).status).toBe(204);
    expect((await call('get', `/${id}/posts/${pid}`)).status).toBe(404);
  });

  it('a wide photo is refused for Instagram on an extra post, and adding Instagram checks the photo', async () => {
    const id = await mk();
    const pid = (await call('post', `/${id}/posts`, { kind: 'image', channels: ['facebook'] })).body.id;
    expect((await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: WIDE })).status).toBe(201);
    const res = await call('patch', `/${id}/posts/${pid}`, { channels: ['facebook', 'instagram'] });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INSTAGRAM_RATIO');
  });

  it('a reel post takes a reel and no photos; an image post takes no reel', async () => {
    const id = await mk();
    const reel = (await call('post', `/${id}/posts`, { kind: 'reel', channels: ['instagram'] })).body.id;
    const image = (await call('post', `/${id}/posts`, { kind: 'image' })).body.id;
    expect((await call('post', `/${id}/posts/${reel}/assets`, { asset_variant_id: VARIANT })).status).toBe(409);
    expect((await call('put', `/${id}/posts/${image}/reel`, { render_id: RENDER })).status).toBe(409);
    const put = await call('put', `/${id}/posts/${reel}/reel`, { render_id: RENDER, audio_id: '55', audio_volume: 60, video_volume: 40 });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ post_id: reel, render_id: RENDER, audio_id: '55' });
    expect((await call('get', `/${id}/posts/${reel}`)).body.reel.render_id).toBe(RENDER);
  });

  it("the campaign's own post is changed by the campaign routes, not here", async () => {
    const id = await mk();
    for (const [m, p, b] of [['patch', `/${id}/posts/${id}`, { caption: 'x' }], ['delete', `/${id}/posts/${id}`, undefined], ['post', `/${id}/posts/${id}/assets`, { asset_variant_id: VARIANT }], ['put', `/${id}/posts/${id}/reel`, { render_id: RENDER }]] as const) {
      const res = await call(m, p, b as object | undefined);
      expect([res.status, res.body.code]).toEqual([409, 'LEGACY_POST']);
    }
  });

  it('validates the body', async () => {
    const id = await mk();
    expect((await call('post', `/${id}/posts`, { kind: 'carousel' })).status).toBe(400);
    expect((await call('post', `/${id}/posts`, { kind: 'image', channels: ['tiktok'] })).status).toBe(400);
    expect((await call('post', `/${id}/posts`, { kind: 'image', caption: 'x'.repeat(2201) })).status).toBe(400);
    expect((await call('post', `/${id}/posts`, { kind: 'image', paid: 'yes' })).status).toBe(400);
    const pid = (await call('post', `/${id}/posts`, { kind: 'image' })).body.id;
    expect((await call('patch', `/${id}/posts/${pid}`, {})).status).toBe(400);
    expect((await call('patch', `/${id}/posts/${pid}`, { paid_budget: -1 })).status).toBe(400);
    expect((await call('get', `/${id}/posts/not-a-uuid`)).status).toBe(404);
    expect((await call('get', `/${id}/posts/${NOPE}`)).status).toBe(404);
  });

  it('holds at most 10 posts', async () => {
    const id = await mk();
    for (let i = 0; i < 9; i++) expect((await call('post', `/${id}/posts`, { kind: 'image' })).status).toBe(201);
    const res = await call('post', `/${id}/posts`, { kind: 'image' });
    expect([res.status, res.body.code]).toEqual([409, 'LIMIT']);
  });

  it('only a draft campaign changes, and only managers write', async () => {
    const id = await mk();
    const pid = (await call('post', `/${id}/posts`, { kind: 'image' })).body.id;
    await pg.query(`UPDATE campaigns SET status = 'pending_approval' WHERE id = $1`, [id]);
    for (const res of [
      await call('post', `/${id}/posts`, { kind: 'image' }),
      await call('patch', `/${id}/posts/${pid}`, { caption: 'x' }),
      await call('delete', `/${id}/posts/${pid}`),
      await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: VARIANT }),
      await call('put', `/${id}/posts/${pid}/reel`, { render_id: RENDER }),
    ]) expect([res.status, res.body.code]).toEqual([409, 'INVALID_STATE']);
    await pg.query(`UPDATE campaigns SET status = 'draft' WHERE id = $1`, [id]);
    expect((await call('post', `/${id}/posts`, { kind: 'image' }, 'volunteer')).status).toBe(403);
    expect((await call('patch', `/${id}/posts/${pid}`, { caption: 'x' }, 'volunteer')).status).toBe(403);
    expect((await call('get', `/${id}/posts`, undefined, 'volunteer', MANAGER)).status).toBe(200);
    expect((await call('get', `/${id}/posts`, undefined, 'volunteer', OTHER)).status).toBe(404);
  });

  it('submit needs every extra post to be complete', async () => {
    const id = await mk();
    await call('post', `/${id}/assets`, { asset_variant_id: VARIANT });
    expect((await call('post', `/${id}/submit`)).status).toBe(200);
    await call('post', `/${id}/withdraw`);
    const pid = (await call('post', `/${id}/posts`, { kind: 'image' })).body.id;
    const refused = await call('post', `/${id}/submit`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('INCOMPLETE');
    expect(refused.body.message).toContain(pid);
    expect(refused.body.message).toContain('a photo');
    await call('patch', `/${id}/posts/${pid}`, { caption: 'Second', channels: ['facebook'] });
    await call('post', `/${id}/posts/${pid}/assets`, { asset_variant_id: VARIANT2 });
    expect((await call('post', `/${id}/submit`)).status).toBe(200);
  });
});
