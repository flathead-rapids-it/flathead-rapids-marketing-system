// Independent checks of the Campaign + Post merge (written by the tester, not the builder).
// 1. Backfill 006 on legacy data of every shape: one post per campaign, id = campaign id, no duplicates,
//    legacy rows untouched, a second run changes nothing.
// 2. Every route the campaigns router has answers OPTIONS 204 before sign-in (walks the router, so a new route is covered).
// 3. Dual write: after each legacy and new-route write, the legacy post and its copy agree.
// 4. POSTS_READ_V2 off and on return the same list.
import express from 'express';
import request from 'supertest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

jest.mock('@frys/auth-middleware', () => ({
  ...jest.requireActual('@frys/auth-middleware'),
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: '00000000-0000-4000-8000-0000000000aa', roles: ['marketing_manager'] };
    next();
  },
}));

import { createCampaignsRouter } from '../src/routes/campaigns';

const MIG = join(__dirname, '../src/db/migrations');
const files = readdirSync(MIG).sort();
const sql = (f: string) => readFileSync(join(MIG, f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX');
const U = '00000000-0000-4000-8000-0000000000aa';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const RENDER = '66666666-6666-4666-8666-666666666666';
const ids = [0, 1, 2, 3, 4].map((i) => `0000000${i}-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`);

const studio: any = {
  viewUrl: async (id: string) => ({ ok: true, url: `https://x/${id}`, storage_key: `v/${id}`, width: 1080, height: 1080 }),
  reelViewUrl: async (id: string) => ({ ok: true, url: `https://x/${id}`, storage_key: `r/${id}`, width: 1080, height: 1920, duration_ms: 15000 }),
};
const publisher: any = { publish: async () => ({ status: 200, body: {} }) };

const mkPg = async (upTo: string) => {
  const pg = new PGlite();
  for (const f of files.filter((x) => x.slice(0, 3) <= upTo)) await pg.exec(sql(f));
  return pg;
};
const camp = (pg: PGlite, id: string, status: string, kind: string | null, caption: string, targets: string[]) =>
  pg.query(
    `INSERT INTO campaigns (id, name, objective, status, media_type, flight_start, flight_end, goal_metric, goal_value, caption, targets, created_by, post_kind)
     VALUES ($1,'n','awareness',$2,'free','2026-12-01','2026-12-31','reach',1,$3,$4,$5,$6)`,
    [id, status, caption, JSON.stringify(targets), U, kind]
  );
const hashTables = async (pg: PGlite, tables: string[]) => {
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = JSON.stringify((await pg.query<any>(`SELECT * FROM ${t} ORDER BY 1,2`)).rows);
  return out;
};

describe('backfill 006 on legacy data', () => {
  let pg: PGlite;
  beforeAll(async () => {
    pg = await mkPg('004');
    await camp(pg, ids[0], 'draft', null, 'plain', ['facebook']); // post_kind NULL = image
    await camp(pg, ids[1], 'approved', 'image', 'with photos', ['facebook', 'instagram']);
    await camp(pg, ids[2], 'posted', 'reel', 'a reel', ['instagram']);
    await camp(pg, ids[3], 'rejected', 'image', 'rejected', []);
    await camp(pg, ids[4], 'pending_approval', 'image', '', ['facebook']);
    await pg.query(`INSERT INTO campaign_assets (campaign_id, asset_variant_id, caption, channels, added_by) VALUES ($1,$2,'c1','["facebook"]',$4),($1,$3,NULL,'[]',$4)`, [ids[1], V1, V2, U]);
    await pg.query(`INSERT INTO campaign_reels (campaign_id, render_id, audio_id, audio_volume, video_volume, added_by) VALUES ($1,$2,'a',70,30,$3)`, [ids[2], RENDER, U]);
    await pg.query(`INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, dry_run, scheduled_by) VALUES ($1,'facebook',NOW() + INTERVAL '1 day','scheduled',FALSE,$2)`, [ids[1], U]);
    await pg.exec(sql('005_campaign_posts.sql'));
  });
  afterAll(() => pg.close());

  it('every legacy campaign gets exactly one post with id = campaign id; nothing duplicated; legacy rows unchanged; second run changes nothing', async () => {
    const legacy = ['campaigns', 'campaign_assets', 'campaign_reels', 'campaign_schedules'];
    const copies = ['campaign_posts', 'campaign_post_assets', 'campaign_post_reels', 'campaign_post_schedules'];
    const before = await hashTables(pg, legacy);
    await pg.exec(sql('006_backfill_posts.sql'));
    const afterOne = await hashTables(pg, copies);
    const posts = (await pg.query<any>('SELECT id, campaign_id, kind, state FROM campaign_posts ORDER BY id')).rows;
    expect(posts.map((p: any) => p.id)).toEqual([...ids].sort());
    for (const p of posts) expect(p.campaign_id).toBe(p.id);
    expect(Object.fromEntries(posts.map((p: any) => [p.id, [p.kind, p.state]]))).toEqual({
      [ids[0]]: ['image', 'draft'], [ids[1]]: ['image', 'ready'], [ids[2]]: ['reel', 'posted'], [ids[3]]: ['image', 'draft'], [ids[4]]: ['image', 'draft'],
    });
    expect((await pg.query<any>('SELECT count(*)::int n FROM campaign_post_assets')).rows[0].n).toBe(2);
    expect((await pg.query<any>('SELECT count(*)::int n FROM campaign_post_reels')).rows[0].n).toBe(1);
    expect((await pg.query<any>('SELECT count(*)::int n FROM campaign_post_schedules')).rows[0].n).toBe(1);
    await pg.exec(sql('006_backfill_posts.sql'));
    await pg.exec(sql('006_backfill_posts.sql'));
    expect(await hashTables(pg, copies)).toEqual(afterOne);
    expect(await hashTables(pg, legacy)).toEqual(before);
  });
});

describe('routes: preflight, dual write, flag', () => {
  let pg: PGlite;
  let app: express.Express;
  let router: any;
  beforeAll(async () => {
    pg = await mkPg('999');
    router = createCampaignsRouter({ db: { query: (t: string, p?: unknown[]) => pg.query(t, p as any[]) as any } as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' } });
    app = express();
    app.use(express.json());
    app.use('/campaigns', router);
  });
  afterAll(() => pg.close());
  beforeEach(() => { delete process.env.POSTS_READ_V2; });

  const walk = (stack: any[]): string[] =>
    stack.flatMap((l: any) =>
      l.route ? [`${Object.keys(l.route.methods).join(',')} ${l.route.path}`] : l.handle?.stack ? walk(l.handle.stack) : []
    );

  it('OPTIONS answers 204 with no sign-in on every route of the router; unsigned calls never give 5xx', async () => {
    const routes = walk(router.stack);
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter((r) => r.includes('/posts')).length).toBeGreaterThanOrEqual(12);
    for (const r of routes) {
      const [method, rawPath] = r.split(' ');
      const path = rawPath.replace(/:\w+/g, '99999999-9999-4999-8999-999999999999');
      const url = `/campaigns${path === '/' ? '' : path}`;
      const res = await request(app).options(url);
      expect([r, res.status]).toEqual([r, 204]);
      const unauth = await (request(app) as any)[method](url);
      expect([r, unauth.status]).toEqual([r, 401]);
    }
  });

  const call = (m: 'get' | 'post' | 'patch' | 'put' | 'delete', p: string, b?: object) => {
    const r = request(app)[m](`/campaigns${p}`).set('authorization', 'Bearer x');
    return b ? r.send(b) : r;
  };
  const same = async (id: string) => {
    const c = (await pg.query<any>("SELECT COALESCE(post_kind, 'image') k, caption, targets FROM campaigns WHERE id = $1", [id])).rows[0];
    const p = (await pg.query<any>('SELECT kind, caption, channels FROM campaign_posts WHERE id = $1', [id])).rows[0];
    expect(p).toEqual({ kind: c.k, caption: c.caption, channels: c.targets });
    const a = (await pg.query<any>('SELECT asset_variant_id, caption FROM campaign_assets WHERE campaign_id = $1 ORDER BY 1', [id])).rows;
    const pa = (await pg.query<any>('SELECT asset_variant_id, caption FROM campaign_post_assets WHERE post_id = $1 ORDER BY 1', [id])).rows;
    expect(pa).toEqual(a);
  };

  it('legacy and new routes keep campaigns and campaign_posts equal; delete removes both; flag off = on', async () => {
    const body = { name: 'C', objective: 'awareness', media_type: 'free', flight_start: '2026-12-01', flight_end: '2026-12-31', goal_metric: 'reach', goal_value: 1, caption: 'Hi', targets: ['facebook'] };
    const id = (await call('post', '', body)).body.id;
    await same(id);
    await call('patch', `/${id}`, { caption: 'two' });
    await same(id);
    await call('post', `/${id}/assets`, { asset_variant_id: V1, caption: 'x' });
    await call('post', `/${id}/assets`, { asset_variant_id: V2 });
    await same(id);
    expect((await call('patch', `/${id}/posts/${id}`, { caption: 'via new' })).status).toBe(409); // the legacy post is changed by the campaign routes
    await same(id);
    const extra = await call('post', `/${id}/posts`, { kind: 'image', channels: ['facebook'], caption: 'extra' });
    expect(extra.status).toBe(201);
    await same(id);
    expect((await pg.query<any>('SELECT count(*)::int n FROM campaign_posts WHERE campaign_id = $1', [id])).rows[0].n).toBe(2);
    await call('delete', `/${id}/assets/${V1}`);
    await same(id);
    const off = (await call('get', `/${id}/posts`)).body;
    process.env.POSTS_READ_V2 = 'true';
    const on = (await call('get', `/${id}/posts`)).body;
    // Known difference (see the test report): the V2 read adds overlay and position to each photo. Compared without them.
    const strip = (b: any) => b.data.map(({ updated_at, assets, ...p }: any) => ({ ...p, assets: (assets ?? []).map(({ overlay, position, ...a }: any) => a) }));
    expect(strip(on)).toEqual(strip(off));
    expect(off.data).toHaveLength(2);
    delete process.env.POSTS_READ_V2;
    expect((await call('delete', `/${id}`)).status).toBe(204);
    expect((await pg.query<any>('SELECT 1 FROM campaigns WHERE id = $1', [id])).rows).toEqual([]);
    expect((await pg.query<any>('SELECT 1 FROM campaign_assets WHERE campaign_id = $1', [id])).rows).toEqual([]);
    expect((await pg.query<any>('SELECT 1 FROM campaign_posts WHERE campaign_id = $1', [id])).rows).toEqual([]);
    expect((await pg.query<any>('SELECT 1 FROM campaign_post_assets WHERE post_id = $1', [id])).rows).toEqual([]);
  });
});
