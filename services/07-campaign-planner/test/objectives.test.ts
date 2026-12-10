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

import { createObjectivesRouter } from '../src/objectives/router';
import { PUBLISHED_POSTS_SQL } from './publishedPosts';
import { fireItem, itemReelFields } from '../src/objectives/item-fire';
import type { PublisherClient, StudioClient } from '../src/clients';
import type { SchedulerPort } from '../src/scheduler';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const WIDE = '33333333-3333-4333-8333-333333333333';
const RENDER = '66666666-6666-4666-8666-666666666666';
const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const ADMIN = '00000000-0000-4000-8000-0000000000cc';
const NOPE = '99999999-9999-4999-8999-999999999999';

const studio: StudioClient = {
  async viewUrl(id) {
    return id === WIDE
      ? { ok: true, url: 'https://img.example/w.jpg', storage_key: 'variants/w.jpg', width: 3000, height: 1000 }
      : { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/${id}/p.jpg`, width: 1080, height: 1080 };
  },
  async reelViewUrl(id) {
    return { ok: true, url: `https://reel.example/${id}.mp4`, storage_key: `reels/${id}.mp4`, width: 1080, height: 1920, duration_ms: 15000, audio: renderAudio };
  },
};
/** The track the stubbed render was made with (none by default). */
let renderAudio: { audio_id: string; audio_title: string | null; audio_artist: string | null } | undefined;
const published: any[] = [];
let publishAnswer: { status: number; body: any } = { status: 201, body: { dry_run: false, posts: [{ status: 'published' }] } };
let containerAnswer: { status: number; body: any } = { status: 200, body: { dry_run: 'container', container: { container_id: 'RC1', status_code: 'FINISHED', audio_configuration: { audio_id: '555', audio_volume: 100, video_volume: 100 } } } };
const publisher: PublisherClient = {
  publish: async (req) => {
    published.push(req);
    if (req.dry_run === 'container') return containerAnswer;
    return req.dry_run ? { status: 200, body: { dry_run: true, posts: [{ status: 'dry_run' }] } } : publishAnswer;
  },
};
const timers = new Map<string, { at: Date; item: boolean }>();
const scheduler: SchedulerPort = {
  async set(_o, channel, at, postId, item) { timers.set(`${postId}:${channel}`, { at, item: !!item }); },
  async remove(_o, channel, postId) { timers.delete(`${postId}:${channel}`); },
};

let pg: PGlite;
let app: express.Express;
const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };

beforeAll(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  await pg.exec(PUBLISHED_POSTS_SQL);
  app = express();
  app.use(express.json());
  app.use('/objectives', createObjectivesRouter({ db: db as any, studio, publisher, scheduler, authConfig: { tenantId: 't', clientId: 'c' } }));
});
afterAll(() => pg.close());
beforeEach(() => { published.length = 0; timers.clear(); publishAnswer = { status: 201, body: { dry_run: false, posts: [{ status: 'published' }] } }; });

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const call = (method: Method, path: string, body?: object, roles = 'marketing_manager', oid = MANAGER) => {
  const r = request(app)[method](`/objectives${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles).set('x-test-oid', oid);
  return body ? r.send(body) : r;
};
const admin = (method: Method, path: string, body?: object) => call(method, path, body, 'admin', ADMIN);
const input = { name: 'Spring signups', objective_type: 'signups', goal_statement: 'Drive signups for 2027 Spring assessments', start_date: '2027-01-01' };
const mk = async (extra: object = {}): Promise<string> => {
  const res = await call('post', '', { ...input, ...extra });
  expect(res.status).toBe(201);
  return res.body.id;
};
/** An image item that is approved and ready to post. */
const approvedItem = async (oid: string, channels = ['facebook']): Promise<string> => {
  const made = await call('post', `/${oid}/items`, { kind: 'image', channels, caption: 'Come play' });
  expect(made.status).toBe(201);
  const id = made.body.id;
  expect((await call('post', `/${oid}/items/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(201);
  expect((await call('post', `/${oid}/items/${id}/submit`)).status).toBe(200);
  expect((await admin('post', `/${oid}/items/${id}/approve`)).status).toBe(200);
  return id;
};

describe('preflight and sign-in', () => {
  it.each(['/', '/templates', `/${NOPE}`, `/${NOPE}/kpis`, `/${NOPE}/items`, `/${NOPE}/items/${NOPE}`, `/${NOPE}/items/${NOPE}/assets`, `/${NOPE}/items/${NOPE}/reel`,
    `/${NOPE}/items/${NOPE}/submit`, `/${NOPE}/items/${NOPE}/approve`, `/${NOPE}/items/${NOPE}/schedule`, `/${NOPE}/items/${NOPE}/schedule/dismiss`, `/${NOPE}/items/${NOPE}/post-now`, `/${NOPE}/items/${NOPE}/music-check`, `/${NOPE}/history`])(
    'OPTIONS %s answers 204 with no sign-in', async (path) => {
      expect((await request(app).options(`/objectives${path === '/' ? '' : path}`)).status).toBe(204);
    });
  it('a route still needs sign-in', async () => {
    expect((await request(app).get('/objectives')).status).toBe(401);
    expect((await request(app).get(`/objectives/${NOPE}/items`)).status).toBe(401);
  });
  it('a guest (no role) is refused', async () => {
    expect((await call('get', '', undefined, '')).status).toBe(403);
  });
});

describe('objectives and KPIs', () => {
  it('a template fills the KPIs, with no targets and one primary', async () => {
    const res = await call('post', '', { ...input, template: 'signups' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.end_date).toBeNull();
    expect(res.body.kpis.map((k: any) => [k.metric, k.source, k.target_value, k.is_primary])).toEqual([['signups', 'signup_events', null, true], ['link_clicks', 'meta_insights', null, false]]);
  });
  it('lists templates and filters the list', async () => {
    expect((await call('get', '/templates')).body.data.map((t: any) => t.key)).toEqual(['mindshare', 'signups', 'engagement', 'event', 'custom']);
    const id = await mk({ name: 'Findable' });
    const list = await call('get', '?status=draft&limit=100');
    expect(list.body.data.some((o: any) => o.id === id && o.item_count === 0)).toBe(true);
    expect((await call('get', '?status=nope')).status).toBe(400);
  });
  it('refuses a bad body and a volunteer writing', async () => {
    expect((await call('post', '', { ...input, objective_type: 'x' })).status).toBe(400);
    expect((await call('post', '', { ...input, end_date: '2026-12-31' })).status).toBe(400);
    expect((await call('post', '', { ...input, template: 'zzz' })).status).toBe(400);
    expect((await call('post', '', input, 'volunteer')).status).toBe(403);
    expect((await call('get', '', undefined, 'volunteer')).status).toBe(200);
  });
  it('an unknown id is a clear not found', async () => {
    expect((await call('get', `/${NOPE}`)).status).toBe(404);
    expect((await call('get', '/not-a-uuid')).status).toBe(404);
  });
  it('KPI: add with a target, source follows the metric, one primary, delete', async () => {
    const id = await mk();
    const a = await call('post', `/${id}/kpis`, { metric: 'reach', label: 'Reach', target_value: 5000, source: 'signup_events' });
    expect(a.status).toBe(201);
    expect(a.body.source).toBe('meta_insights');
    const b = await call('post', `/${id}/kpis`, { metric: 'signups', is_primary: true, target_value: 100, target_by: '2027-02-15' });
    await call('patch', `/${id}/kpis/${a.body.id}`, { is_primary: true });
    const got = await call('get', `/${id}`);
    expect(got.body.kpis.filter((k: any) => k.is_primary).map((k: any) => k.id)).toEqual([a.body.id]);
    expect((await call('post', `/${id}/kpis`, { metric: 'bogus' })).status).toBe(400);
    expect((await call('delete', `/${id}/kpis/${b.body.id}`)).status).toBe(204);
    expect((await call('delete', `/${id}/kpis/${b.body.id}`)).status).toBe(404);
  });
  it('status moves along the allowed steps only; a draft with no items can be deleted', async () => {
    const id = await mk();
    expect((await call('patch', `/${id}`, { status: 'ended' })).status).toBe(409);
    expect((await call('patch', `/${id}`, { status: 'active' })).body.status).toBe('active');
    expect((await call('delete', `/${id}`)).status).toBe(409);
    const d = await mk();
    expect((await call('delete', `/${d}`)).status).toBe(204);
    expect((await call('get', `/${d}`)).status).toBe(404);
  });
});

describe('media items and approval', () => {
  it('an item is complete only with content, a caption and a channel', async () => {
    const oid = await mk();
    const made = await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: '' });
    const res = await call('post', `/${oid}/items/${made.body.id}/submit`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/a photo.*a caption/);
  });
  it('only an admin approves or rejects; a manager gets 403', async () => {
    const oid = await mk();
    const made = await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: 'Hi' });
    const id = made.body.id;
    await call('post', `/${oid}/items/${id}/assets`, { asset_variant_id: VARIANT });
    await call('post', `/${oid}/items/${id}/submit`);
    expect((await call('post', `/${oid}/items/${id}/approve`)).status).toBe(403);
    expect((await call('post', `/${oid}/items/${id}/reject`, { reason: 'no' })).status).toBe(403);
    expect((await admin('post', `/${oid}/items/${id}/reject`, {})).status).toBe(400);
    const rej = await admin('post', `/${oid}/items/${id}/reject`, { reason: 'Blurry' });
    expect(rej.body).toMatchObject({ state: 'rejected', rejected_reason: 'Blurry' });
    expect((await call('post', `/${oid}/items/${id}/revise`)).body.state).toBe('draft');
  });
  it('approved_by is the admin token', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    const item = (await call('get', `/${oid}/items/${id}`)).body;
    expect(item.approved_by).toBe(ADMIN);
    expect(item.state).toBe('approved');
    expect(item.objective_status).toBe('draft');
  });
  it('an item cannot change after it is submitted, and an unknown item is not found', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    expect((await call('patch', `/${oid}/items/${id}`, { caption: 'Changed' })).status).toBe(409);
    expect((await call('post', `/${oid}/items/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(409);
    expect((await call('get', `/${oid}/items/${NOPE}`)).status).toBe(404);
    expect((await call('get', `/${NOPE}/items`)).status).toBe(404);
  });
  it('Instagram needs a photo of 4:5 to 1.91:1 and a Reel needs a finished 9:16 render', async () => {
    const oid = await mk();
    const ig = (await call('post', `/${oid}/items`, { kind: 'image', channels: ['instagram'], caption: 'x' })).body.id;
    expect((await call('post', `/${oid}/items/${ig}/assets`, { asset_variant_id: WIDE })).status).toBe(422);
    const reel = (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['instagram'], caption: 'x' })).body.id;
    expect((await call('post', `/${oid}/items/${reel}/assets`, { asset_variant_id: VARIANT })).status).toBe(409);
    expect((await call('put', `/${oid}/items/${reel}/reel`, { render_id: RENDER })).status).toBe(200);
    expect((await call('get', `/${oid}/items/${reel}`)).body.reel.render_id).toBe(RENDER);
    expect((await call('post', `/${oid}/items/${reel}/submit`)).status).toBe(200);
  });
  it('a Reel keeps the track of its render unless one is sent; no track stays no track; it reaches the Publisher', async () => {
    const oid = await mk();
    const mkReel = async () => (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['instagram'], caption: 'x' })).body.id;
    const a = await mkReel();
    renderAudio = undefined;
    expect((await call('put', `/${oid}/items/${a}/reel`, { render_id: RENDER })).body).toMatchObject({ audio_id: null, audio_volume: null });
    renderAudio = { audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv' };
    const b = await mkReel();
    expect((await call('put', `/${oid}/items/${b}/reel`, { render_id: RENDER })).body).toMatchObject({ audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv', audio_volume: 100, video_volume: 100 });
    const c = await mkReel();
    expect((await call('put', `/${oid}/items/${c}/reel`, { render_id: RENDER, audio_id: '777', audio_volume: 60, video_volume: 40 })).body).toMatchObject({ audio_id: '777', audio_title: null, audio_volume: 60, video_volume: 40 });
    const f = await itemReelFields(db, studio, b, 'Bearer x');
    expect(f).toMatchObject({ ok: true, reel: { audio: { audio_id: '555', audio_volume: 100, video_volume: 100 } } });
    renderAudio = undefined;
  });
  it('music-check asks Instagram for one practice container and never posts', async () => {
    const oid = await mk();
    const id = (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['instagram'], caption: 'Go' })).body.id;
    renderAudio = undefined;
    await call('put', `/${oid}/items/${id}/reel`, { render_id: RENDER });
    expect((await call('post', `/${oid}/items/${id}/music-check`)).status).toBe(409); // no music chosen
    await call('put', `/${oid}/items/${id}/reel`, { render_id: RENDER, audio_id: '555', audio_volume: 70, video_volume: 30 });
    const ok = await call('post', `/${oid}/items/${id}/music-check`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ accepted: true, status_code: 'FINISHED' });
    expect(ok.body.message).toMatch(/Music accepted by Instagram/);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ dry_run: 'container', targets: ['instagram'], item_id: id, reel: { audio: { audio_id: '555', audio_volume: 70, video_volume: 30 } } });
    expect((await pg.query('SELECT 1 FROM media_item_schedules WHERE item_id = $1', [id])).rows).toHaveLength(0);
    containerAnswer = { status: 200, body: { container: { status_code: 'ERROR', status: 'Audio not allowed' } } };
    expect((await call('post', `/${oid}/items/${id}/music-check`)).body).toMatchObject({ accepted: false });
    containerAnswer = { status: 200, body: { container: { status_code: 'IN_PROGRESS' } } };
    expect((await call('post', `/${oid}/items/${id}/music-check`)).body).toMatchObject({ accepted: null });
    containerAnswer = { status: 502, body: { code: 'META_ERROR', message: 'Invalid audio id.' } };
    const bad = await call('post', `/${oid}/items/${id}/music-check`);
    expect(bad.status).toBe(502);
    expect(bad.body.message).toMatch(/Nothing was posted/);
    containerAnswer = { status: 403, body: { code: 'FORBIDDEN', message: 'Only an admin can use dry_run "container"' } };
    expect((await call('post', `/${oid}/items/${id}/music-check`)).status).toBe(403);
    expect(published.every((r) => r.dry_run === 'container')).toBe(true); // nothing real was ever sent
    containerAnswer = { status: 200, body: { dry_run: 'container', container: { container_id: 'RC1', status_code: 'FINISHED' } } };
  });
  it('paid ads are not available yet and links must be web addresses', async () => {
    const oid = await mk();
    expect((await call('post', `/${oid}/items`, { kind: 'image', paid: true })).status).toBe(400);
    expect((await call('post', `/${oid}/items`, { kind: 'image', link_url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await call('post', `/${oid}/items`, { kind: 'image', link_url: 'https://club.example/signup?utm_source=ig' })).status).toBe(201);
  });
  it('history records who did what, as object ids', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    const h = (await call('get', `/${oid}/items/${id}/history`)).body.data;
    expect(h.map((e: any) => e.action)).toEqual(['created', 'submitted', 'approved']);
    expect(h[2].actor).toBe(ADMIN);
  });
});

describe('Post now, schedule, ended', () => {
  it('post now is a dry run unless dry_run is exactly false; the Publisher gets the item id and the objective id', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    const dry = await call('post', `/${oid}/items/${id}/post-now`, {});
    expect(dry.status).toBe(200);
    expect(published[0]).toMatchObject({ campaign_id: oid, item_id: id, dry_run: true, targets: ['facebook'] });
    expect((await call('get', `/${oid}/items/${id}`)).body.state).toBe('approved');
    const live = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
    expect(live.body.results).toEqual({ facebook: 'posted' });
    expect(published[1]).toMatchObject({ dry_run: false, idempotency_key: `${id}:facebook:2` });
    expect((await call('get', `/${oid}/items/${id}`)).body.state).toBe('posted');
    expect((await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false })).status).toBe(409);
  });
  it('an item that is not approved, or an objective that is paused, posts nothing', async () => {
    const oid = await mk();
    const draft = (await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: 'x' })).body.id;
    expect((await call('post', `/${oid}/items/${draft}/post-now`, {})).status).toBe(409);
    const id = await approvedItem(oid);
    await call('patch', `/${oid}`, { status: 'active' });
    await call('patch', `/${oid}`, { status: 'paused' });
    expect((await call('post', `/${oid}/items/${id}/post-now`, {})).status).toBe(409);
    expect(published).toHaveLength(0);
  });
  it('an unknown outcome blocks a second post until someone checks the Page', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    publishAnswer = { status: 502, body: { code: 'META_DOWN' } };
    const first = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
    expect(first.body.results.facebook).toBe('unknown');
    expect((await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false })).status).toBe(409);
  });
  it('a 503 NOT_CONFIGURED from the Publisher is failed with "Nothing was posted"', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    publishAnswer = { status: 503, body: { code: 'NOT_CONFIGURED', message: 'The Reel queue is not configured.' } };
    const first = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
    expect(first.body.results.facebook).toBe('failed');
    const row = (await pg.query(`SELECT state, result FROM media_item_schedules WHERE item_id = $1`, [id])).rows[0] as any;
    expect(row.state).toBe('failed');
    expect(row.result.message).toContain('Nothing was posted');
  });
  it('other 5xx answers and 503 with another code stay unknown', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    publishAnswer = { status: 503, body: { code: 'META_DOWN' } };
    expect((await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false })).body.results.facebook).toBe('unknown');
  });
  it('schedule sets a timer for the item, cancel removes it, and ending the objective cancels what has not fired', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    expect((await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: at } })).status).toBe(200);
    expect(timers.get(`${id}:facebook`)?.item).toBe(true);
    expect((await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: 'soon' } })).status).toBe(400);
    expect((await call('delete', `/${oid}/items/${id}/schedule`)).status).toBe(200);
    expect(timers.size).toBe(0);
    await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: at } });
    await call('patch', `/${oid}`, { status: 'active' });
    await call('patch', `/${oid}`, { status: 'ended' });
    expect(timers.size).toBe(0);
    expect((await call('get', `/${oid}/items/${id}/schedule`)).body.data[0].state).toBe('cancelled');
    expect((await call('post', `/${oid}/items`, { kind: 'image' })).status).toBe(409);
    expect((await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false })).status).toBe(409);
  });
  it('dismiss clears a stale unknown row, never touches a live post, and refuses other states', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, ['facebook', 'instagram']);
    const row = (ch: string) => pg.query(`SELECT state, result FROM media_item_schedules WHERE item_id = $1 AND channel = $2`, [id, ch]).then((r) => r.rows[0] as any);
    const ins = (ch: string, st: string) => pg.query(`INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by, result) VALUES ($1, $2, $3, NOW(), $4, FALSE, $5, '{"code":"X"}'::jsonb)`, [id, ch, oid, st, MANAGER]);
    expect((await call('post', `/${oid}/items/${id}/schedule/dismiss`, {})).status).toBe(409);
    await ins('facebook', 'unknown');
    await ins('instagram', 'unknown');
    await pg.query(`INSERT INTO published_posts (campaign_id, post_id, channel, status) VALUES ($1, $2, 'instagram', 'published')`, [oid, id]);
    expect((await call('post', `/${oid}/items/${id}/schedule/dismiss`, { channel: 'tiktok' })).status).toBe(400);
    expect((await call('post', `/${oid}/items/${id}/schedule/dismiss`, { channel: 'instagram' }, 'volunteer')).status).toBe(403);
    expect((await call('post', `/${oid}/items/${id}/schedule/dismiss`, { channel: 'instagram' })).status).toBe(409);
    expect((await row('instagram')).state).toBe('unknown');
    expect((await call('post', `/${oid}/items/${id}/schedule/dismiss`, {})).status).toBe(200);
    const fb = await row('facebook');
    expect(fb.state).toBe('cancelled');
    expect(fb.result).toMatchObject({ dismissed: true, was: 'unknown', was_result: { code: 'X' } });
    expect((await row('instagram')).state).toBe('unknown');
  });
  it('a timer that fires after the item was revised posts nothing', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    await pg.query(`INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by) VALUES ($1, 'facebook', $2, NOW(), 'scheduled', FALSE, $3)`, [id, oid, MANAGER]);
    await pg.query(`UPDATE media_items SET state = 'draft' WHERE id = $1`, [id]);
    const out = await fireItem({ db: db as any, studio, publisher, serviceKey: 'k' }, { campaign_id: oid, item_id: id, channel: 'facebook' });
    expect(out).toBe('skipped:not_approved');
    expect(published).toHaveLength(0);
  });
  it('P-1: a due post of a paused objective is held; an ended one keeps NOT_APPROVED; a draft one still fires; resume posts nothing', async () => {
    const due = async (oid: string, id: string) => {
      await pg.query(`INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by) VALUES ($1, 'facebook', $2, NOW(), 'scheduled', FALSE, $3)`, [id, oid, MANAGER]);
      return fireItem({ db: db as any, studio, publisher, serviceKey: 'k' }, { campaign_id: oid, item_id: id, channel: 'facebook' });
    };
    const row = async (id: string): Promise<any> => (await pg.query(`SELECT state, result FROM media_item_schedules WHERE item_id = $1`, [id])).rows[0];
    const paused = await mk();
    const p = await approvedItem(paused);
    await call('patch', `/${paused}`, { status: 'active' });
    await call('patch', `/${paused}`, { status: 'paused' });
    expect(await due(paused, p)).toBe('skipped:not_approved');
    expect((await row(p)).state).toBe('cancelled');
    expect((await row(p)).result).toMatchObject({ code: 'PAUSED', held: true });
    await call('patch', `/${paused}`, { status: 'active' });
    expect((await row(p)).state).toBe('cancelled');
    expect(published).toHaveLength(0);
    const ended = await mk();
    const e = await approvedItem(ended);
    await call('patch', `/${ended}`, { status: 'active' });
    await call('patch', `/${ended}`, { status: 'ended' });
    expect(await due(ended, e)).toBe('skipped:not_approved');
    expect((await row(e)).result).toMatchObject({ code: 'NOT_APPROVED' });
    const draftObj = await mk();
    const d = await approvedItem(draftObj);
    expect(await due(draftObj, d)).toBe('posted');
  });
  it('revise of an approved item cancels its timers; after a real post it is refused', async () => {
    const oid = await mk();
    const id = await approvedItem(oid);
    await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: new Date(Date.now() + 3600_000).toISOString() } });
    expect((await call('post', `/${oid}/items/${id}/revise`)).body.state).toBe('draft');
    expect(timers.size).toBe(0);
    const id2 = await approvedItem(oid);
    await call('post', `/${oid}/items/${id2}/post-now`, { dry_run: false });
    expect((await call('post', `/${oid}/items/${id2}/revise`)).status).toBe(409);
  });
});
