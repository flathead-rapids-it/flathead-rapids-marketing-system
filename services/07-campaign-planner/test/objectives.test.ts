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
const R_MAKING = 'aaaaaaaa-0000-4000-8000-000000000001';
const R_FAILED = 'aaaaaaaa-0000-4000-8000-000000000002';
const R_HIDDEN = 'aaaaaaaa-0000-4000-8000-000000000003';
const R_GONE = 'aaaaaaaa-0000-4000-8000-000000000004';
const R_USED = 'aaaaaaaa-0000-4000-8000-000000000006';
const R_OTHER = 'aaaaaaaa-0000-4000-8000-000000000005';

const studio: StudioClient = {
  async viewUrl(id) {
    return id === WIDE
      ? { ok: true, url: 'https://img.example/w.jpg', storage_key: 'variants/w.jpg', width: 3000, height: 1000 }
      : { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/${id}/p.jpg`, width: 1080, height: 1080 };
  },
  async reelViewUrl(id) {
    if (id === R_GONE) return { ok: false, kind: 'not_found', message: 'Reel does not exist' };
    if (id === R_MAKING || id === R_FAILED) return { ok: false, kind: 'not_ready', message: 'Reel is not complete' };
    return { ok: true, url: `https://reel.example/${id}.mp4`, storage_key: `reels/${id}.mp4`, width: 1080, height: 1920, duration_ms: 15000, audio: renderAudio };
  },
};
/** The track the stubbed render was made with (none by default). */
let renderAudio: { audio_id: string; audio_title: string | null; audio_artist: string | null } | undefined;
const published: any[] = [];
/** A different Publisher answer for one channel (the first target of a real post). */
let answerFor: Record<string, { status: number; body: any }> = {};
let publishAnswer: { status: number; body: any } = { status: 201, body: { dry_run: false, posts: [{ status: 'published' }] } };
let containerAnswer: { status: number; body: any } = { status: 200, body: { dry_run: 'container', container: { container_id: 'RC1', status_code: 'FINISHED', audio_configuration: { audio_id: '555', audio_volume: 100, video_volume: 100 } } } };
const publisher: PublisherClient = {
  publish: async (req) => {
    published.push(req);
    if (req.dry_run === 'container') return containerAnswer;
    if (!req.dry_run && answerFor[req.targets?.[0]]) return answerFor[req.targets[0]];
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
  // Studio's table, in the same database. Only the columns the planner reads.
  await pg.exec(`CREATE TABLE reel_renders (id UUID PRIMARY KEY, status TEXT NOT NULL, error TEXT, title TEXT, duration_ms INT, archived_at TIMESTAMPTZ)`);
  await pg.exec(`INSERT INTO reel_renders (id, status, error, title, duration_ms, archived_at) VALUES
    ('${RENDER}', 'complete', NULL, 'Spring', 15000, NULL), ('${R_OTHER}', 'complete', NULL, 'Other', 9000, NULL), ('${R_USED}', 'complete', NULL, 'Used', 8000, NULL),
    ('${R_MAKING}', 'processing', NULL, NULL, NULL, NULL), ('${R_FAILED}', 'failed', 'ffmpeg exited 1', NULL, NULL, NULL),
    ('${R_HIDDEN}', 'complete', NULL, 'Old', 9000, NOW())`);
  app = express();
  app.use(express.json());
  app.use('/objectives', createObjectivesRouter({ db: db as any, studio, publisher, scheduler, authConfig: { tenantId: 't', clientId: 'c' } }));
});
afterAll(() => pg.close());
beforeEach(() => { answerFor = {}; published.length = 0; timers.clear(); publishAnswer = { status: 201, body: { dry_run: false, posts: [{ status: 'published' }] } }; });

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
  it.each(['/', '/templates', `/${NOPE}`, `/${NOPE}/kpis`, `/${NOPE}/items`, `/${NOPE}/items/${NOPE}`, `/${NOPE}/items/${NOPE}/assets`, `/${NOPE}/items/${NOPE}/reel`, `/${NOPE}/items/${NOPE}/reel?confirm=1&expected_updated_at=2027-01-01T00:00:00.000Z`,
    `/${NOPE}/items/${NOPE}/submit`, `/${NOPE}/items/${NOPE}/approve`, `/${NOPE}/items/${NOPE}/schedule`, `/${NOPE}/items/${NOPE}/schedule/dismiss`, `/${NOPE}/items/${NOPE}/post-now`, `/${NOPE}/items/${NOPE}/retry`, `/${NOPE}/items/${NOPE}/music-check`, `/${NOPE}/history`])(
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
    const ig = (await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook', 'instagram'], caption: 'x' })).body.id;
    expect((await call('post', `/${oid}/items/${ig}/assets`, { asset_variant_id: WIDE })).status).toBe(422);
    const reel = (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['facebook', 'instagram'], caption: 'x' })).body.id;
    expect((await call('post', `/${oid}/items/${reel}/assets`, { asset_variant_id: VARIANT })).status).toBe(409);
    expect((await call('put', `/${oid}/items/${reel}/reel`, { render_id: RENDER })).status).toBe(200);
    expect((await call('get', `/${oid}/items/${reel}`)).body.reel.render_id).toBe(RENDER);
    expect((await call('post', `/${oid}/items/${reel}/submit`)).status).toBe(200);
  });
  it('a Reel keeps the track of its render unless one is sent; no track stays no track; it reaches the Publisher', async () => {
    const oid = await mk();
    const mkReel = async () => (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['facebook', 'instagram'], caption: 'x' })).body.id;
    const a = await mkReel();
    renderAudio = undefined;
    expect((await call('put', `/${oid}/items/${a}/reel`, { render_id: RENDER })).body).toMatchObject({ audio_id: null, audio_volume: null });
    renderAudio = { audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv' };
    const b = await mkReel();
    expect((await call('put', `/${oid}/items/${b}/reel?confirm=1`, { render_id: RENDER })).body).toMatchObject({ audio_id: '555', audio_title: 'Go Go Go', audio_artist: 'Dhruv', audio_volume: 100, video_volume: 100 });
    const c = await mkReel();
    expect((await call('put', `/${oid}/items/${c}/reel?confirm=1`, { render_id: RENDER, audio_id: '777', audio_volume: 60, video_volume: 40 })).body).toMatchObject({ audio_id: '777', audio_title: null, audio_volume: 60, video_volume: 40 });
    const f = await itemReelFields(db, studio, b, 'Bearer x');
    expect(f).toMatchObject({ ok: true, reel: { audio: { audio_id: '555', audio_volume: 100, video_volume: 100 } } });
    renderAudio = undefined;
  });
  it('music-check asks Instagram for one practice container and never posts', async () => {
    const oid = await mk();
    const id = (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['facebook', 'instagram'], caption: 'Go' })).body.id;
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

describe('Facebook first, Instagram only after Facebook', () => {
  const BOTH = ['facebook', 'instagram'];
  const rowOf = async (id: string, channel: string) => (await pg.query(`SELECT state, dry_run, attempts, result, scheduled_at FROM media_item_schedules WHERE item_id = $1 AND channel = $2`, [id, channel])).rows[0] as any;
  const fire = (oid: string, id: string, channel: string) => fireItem({ db: db as any, studio, publisher, serviceKey: 'k', scheduler }, { campaign_id: oid, item_id: id, channel });
  const schedule = (oid: string, id: string, channel: string, state: string, extra = '') =>
    pg.query(`INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ($1, $2, $3, NOW() - INTERVAL '1 minute', $4, FALSE, $5${extra ? ', ' + extra.split('=')[1] : ''}) ON CONFLICT (item_id, channel) DO UPDATE SET state = EXCLUDED.state, scheduled_at = EXCLUDED.scheduled_at`, [id, channel, oid, state, MANAGER]);

  it('refuses Instagram without Facebook when saving a post', async () => {
    const oid = await mk();
    const made = await call('post', `/${oid}/items`, { kind: 'image', channels: ['instagram'], caption: 'x' });
    expect(made.status).toBe(400);
    expect(made.body.code).toBe('FB_REQUIRED');
    const ok = await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: 'x' });
    expect(ok.status).toBe(201);
    const patched = await call('patch', `/${oid}/items/${ok.body.id}`, { channels: ['instagram'] });
    expect(patched.status).toBe(400);
    expect(patched.body.code).toBe('FB_REQUIRED');
    expect((await call('patch', `/${oid}/items/${ok.body.id}`, { channels: BOTH })).status).toBe(200);
  });

  it('a post saved earlier as Instagram only cannot be submitted, approved, scheduled or posted', async () => {
    const oid = await mk();
    const draft = (await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: 'x' })).body.id;
    await call('post', `/${oid}/items/${draft}/assets`, { asset_variant_id: VARIANT });
    await pg.query(`UPDATE media_items SET channels = '["instagram"]'::jsonb WHERE id = $1`, [draft]);
    const sub = await call('post', `/${oid}/items/${draft}/submit`);
    expect([sub.status, sub.body.code]).toEqual([409, 'FB_REQUIRED']);
    await pg.query(`UPDATE media_items SET state = 'pending_approval' WHERE id = $1`, [draft]);
    const appr = await admin('post', `/${oid}/items/${draft}/approve`);
    expect([appr.status, appr.body.code]).toEqual([409, 'FB_REQUIRED']);
    await pg.query(`UPDATE media_items SET state = 'approved' WHERE id = $1`, [draft]);
    const sched = await call('put', `/${oid}/items/${draft}/schedule`, { times: { instagram: new Date(Date.now() + 3 * 3600_000).toISOString() } });
    expect([sched.status, sched.body.code]).toEqual([409, 'FB_REQUIRED']);
    const now = await call('post', `/${oid}/items/${draft}/post-now`, { dry_run: false });
    expect([now.status, now.body.code]).toEqual([409, 'FB_REQUIRED']);
    expect(published).toHaveLength(0);
  });

  it('Post now fires Facebook first even when Instagram is listed first', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    await pg.query(`UPDATE media_items SET channels = '["instagram","facebook"]'::jsonb WHERE id = $1`, [id]);
    const res = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
    expect(res.body.results).toEqual({ facebook: 'posted', instagram: 'posted' });
    expect(published.map((p) => p.targets[0])).toEqual(['facebook', 'instagram']);
  });

  it('Post now stops after a failed Facebook: Instagram is not even sent to the Publisher', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    answerFor = { facebook: { status: 201, body: { dry_run: false, posts: [{ status: 'failed' }] } } };
    const res = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
    expect(res.body.results).toEqual({ facebook: 'failed', instagram: 'skipped:facebook_not_posted' });
    expect(published.map((p) => p.targets[0])).toEqual(['facebook']);
    expect(await rowOf(id, 'instagram')).toBeUndefined();
  });

  it('a schedule with Instagram before Facebook is refused; Facebook timer is set first', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    const early = new Date(Date.now() + 3 * 3600_000).toISOString();
    const late = new Date(Date.now() + 4 * 3600_000).toISOString();
    expect((await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: late, instagram: early } })).status).toBe(400);
    expect((await call('put', `/${oid}/items/${id}/schedule`, { times: { facebook: early, instagram: late } })).status).toBe(200);
    expect(timers.size).toBe(2);
  });

  it('Instagram due while Facebook is still scheduled waits: the row stays scheduled and the timer moves on', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    await schedule(oid, id, 'facebook', 'scheduled');
    await schedule(oid, id, 'instagram', 'scheduled');
    expect(await fire(oid, id, 'instagram')).toBe('waiting:facebook');
    expect((await rowOf(id, 'instagram')).state).toBe('scheduled');
    expect(timers.get(`${id}:instagram`)!.at.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(published).toHaveLength(0);
  });

  it('Instagram is held (cancelled, held, FB_NOT_POSTED) when Facebook failed, was cancelled or never existed', async () => {
    for (const fb of ['failed', 'cancelled', 'unknown', null]) {
      const oid = await mk();
      const id = await approvedItem(oid, BOTH);
      if (fb) await schedule(oid, id, 'facebook', fb);
      await schedule(oid, id, 'instagram', 'scheduled');
      expect(await fire(oid, id, 'instagram')).toBe('skipped:facebook_not_posted');
      const r = await rowOf(id, 'instagram');
      expect(r.state).toBe('cancelled');
      expect(r.result).toMatchObject({ code: 'FB_NOT_POSTED', held: true });
    }
    expect(published).toHaveLength(0);
  });

  it('Instagram gives up waiting after 90 minutes and is held', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    await schedule(oid, id, 'facebook', 'scheduled');
    await schedule(oid, id, 'instagram', 'scheduled');
    await pg.query(`UPDATE media_item_schedules SET scheduled_at = NOW() - INTERVAL '100 minutes' WHERE item_id = $1 AND channel = 'instagram'`, [id]);
    expect(await fire(oid, id, 'instagram')).toBe('skipped:facebook_not_posted');
  });

  it('Instagram posts once the Facebook row is done', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    await schedule(oid, id, 'facebook', 'done');
    await schedule(oid, id, 'instagram', 'scheduled');
    expect(await fire(oid, id, 'instagram')).toBe('posted');
    expect(published.map((p) => p.targets)).toEqual([['instagram']]);
  });

  it('a Facebook Reel the Publisher is still making lets the Instagram Reel start (the poller holds it back)', async () => {
    const oid = await mk();
    const id = (await call('post', `/${oid}/items`, { kind: 'reel', channels: BOTH, caption: 'Go' })).body.id;
    await pg.query(`INSERT INTO media_item_reels (item_id, render_id, share_to_feed, is_ai_generated, added_by) VALUES ($1, $2, TRUE, FALSE, $3)`, [id, RENDER, MANAGER]);
    await pg.query(`UPDATE media_items SET state = 'approved' WHERE id = $1`, [id]);
    await pg.query(`INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by, result) VALUES ($1, 'facebook', $2, NOW(), 'firing', FALSE, $3, '{"reel_job":true}'::jsonb)`, [id, oid, MANAGER]);
    await schedule(oid, id, 'instagram', 'scheduled');
    publishAnswer = { status: 202, body: { dry_run: false, status: 'processing', posts: [{ status: 'pending' }] } };
    expect(await fire(oid, id, 'instagram')).toBe('processing');
  });

  it('a Publisher 409 FB_REQUIRED is a definite failure that says nothing was posted, once', async () => {
    const oid = await mk();
    const id = await approvedItem(oid, BOTH);
    await schedule(oid, id, 'facebook', 'done');
    await schedule(oid, id, 'instagram', 'scheduled');
    publishAnswer = { status: 409, body: { code: 'FB_REQUIRED', message: 'Instagram posts only after Facebook. Nothing was posted.' } };
    expect(await fire(oid, id, 'instagram')).toBe('failed');
    const r = await rowOf(id, 'instagram');
    expect(r.state).toBe('failed');
    expect(r.result.message).toBe('Instagram posts only after Facebook. Nothing was posted.');
  });

  describe('retry', () => {
    it('retries only the failed Instagram row with a new key, and never touches Facebook', async () => {
      const oid = await mk();
      const id = await approvedItem(oid, BOTH);
      answerFor = { instagram: { status: 201, body: { dry_run: false, posts: [{ status: 'failed' }] } } };
      const first = await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
      expect(first.body.results).toEqual({ facebook: 'posted', instagram: 'failed' });
      answerFor = {};
      published.length = 0;
      const again = await call('post', `/${oid}/items/${id}/retry`, { channel: 'instagram', dry_run: false });
      expect(again.status).toBe(200);
      expect(again.body.results).toEqual({ instagram: 'posted' });
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({ targets: ['instagram'], dry_run: false, idempotency_key: `${id}:instagram:2` });
      expect((await call('get', `/${oid}/items/${id}`)).body.state).toBe('posted');
    });

    it('refuses a row that did not fail, an unknown row, and a bad channel', async () => {
      const oid = await mk();
      const id = await approvedItem(oid, BOTH);
      await call('post', `/${oid}/items/${id}/post-now`, { dry_run: false });
      await pg.query(`UPDATE media_items SET state = 'approved' WHERE id = $1`, [id]);
      expect((await call('post', `/${oid}/items/${id}/retry`, { channel: 'instagram', dry_run: false })).body.code).toBe('NOT_FAILED');
      await pg.query(`UPDATE media_item_schedules SET state = 'unknown' WHERE item_id = $1 AND channel = 'instagram'`, [id]);
      expect((await call('post', `/${oid}/items/${id}/retry`, { channel: 'instagram', dry_run: false })).body.code).toBe('UNKNOWN_OUTCOME');
      expect((await call('post', `/${oid}/items/${id}/retry`, { channel: 'tiktok' })).status).toBe(400);
      expect((await call('post', `/${oid}/items/${id}/retry`, { channel: 'instagram' }, 'volunteer')).status).toBe(403);
    });

    it('retrying Facebook after it failed re-opens the held Instagram row and posts both in order', async () => {
      const oid = await mk();
      const id = await approvedItem(oid, BOTH);
      await schedule(oid, id, 'facebook', 'failed');
      await schedule(oid, id, 'instagram', 'scheduled');
      expect(await fire(oid, id, 'instagram')).toBe('skipped:facebook_not_posted');
      published.length = 0;
      const res = await call('post', `/${oid}/items/${id}/retry`, { channel: 'facebook', dry_run: false });
      expect(res.body.results).toEqual({ facebook: 'posted', instagram: 'posted' });
      expect(published.map((p) => p.targets[0])).toEqual(['facebook', 'instagram']);
    });
  });
});

describe('the Reel of a post: details, remove, typed errors, version check', () => {
  const mkReelPost = async (oid: string) => (await call('post', `/${oid}/items`, { kind: 'reel', channels: ['facebook'], caption: 'x' })).body;
  const put = (oid: string, id: string, body: object, q = '', roles = 'marketing_manager') => call('put', `/${oid}/items/${id}/reel${q}`, body, roles);

  it('GET list and GET one carry state, title, hidden, missing and used_in; any reading role gets them', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    const b = await mkReelPost(oid);
    expect((await put(oid, a.id, { render_id: R_USED })).status).toBe(200);
    expect((await put(oid, b.id, { render_id: R_USED })).status).toBe(409); // same objective: asks first
    expect((await put(oid, b.id, { render_id: R_USED }, '?confirm=1')).status).toBe(200);
    const one = (await call('get', `/${oid}/items/${a.id}`, undefined, 'volunteer')).body.reel;
    expect(one).toMatchObject({ render_id: R_USED, state: 'ready', status: 'complete', title: 'Used', duration_ms: 8000, hidden: false, missing: false, used_in: 2, error: null });
    const list = (await call('get', `/${oid}/items`, undefined, 'volunteer')).body.data;
    expect(list.map((i: any) => i.reel.used_in)).toEqual([2, 2]);
  });
  it('a Reel row with no render says missing; an unreadable library says unknown and is not an error', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    await pg.query('INSERT INTO media_item_reels (item_id, render_id, share_to_feed, is_ai_generated, added_by) VALUES ($1, $2, TRUE, FALSE, $3)', [a.id, R_GONE, MANAGER]);
    expect((await call('get', `/${oid}/items/${a.id}`)).body.reel).toMatchObject({ state: 'missing', missing: true, status: null, used_in: 1 });
    await pg.exec('ALTER TABLE reel_renders RENAME TO reel_renders_off');
    try {
      const res = await call('get', `/${oid}/items/${a.id}`);
      expect(res.status).toBe(200);
      expect(res.body.reel.state).toBe('unknown');
      expect(res.body.reel.render_id).toBe(R_GONE);
    } finally { await pg.exec('ALTER TABLE reel_renders_off RENAME TO reel_renders'); }
  });
  it('other routes do not read the Reel library (no extra fields)', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    await put(oid, a.id, { render_id: RENDER });
    const sub = await call('post', `/${oid}/items/${a.id}/submit`);
    expect(sub.status).toBe(200);
    expect(sub.body.reel).not.toHaveProperty('state');
  });
  it('typed errors: missing 404, not ready 409, failed 409 with the reason, hidden 409 until confirmed', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    expect((await put(oid, a.id, { render_id: R_GONE })).body).toMatchObject({ code: 'REEL_MISSING' });
    expect((await put(oid, a.id, { render_id: R_GONE })).status).toBe(404);
    const making = await put(oid, a.id, { render_id: R_MAKING });
    expect([making.status, making.body.code]).toEqual([409, 'REEL_NOT_READY']);
    const failed = await put(oid, a.id, { render_id: R_FAILED });
    expect([failed.status, failed.body.code]).toEqual([409, 'REEL_FAILED']);
    expect(failed.body.message).toContain('ffmpeg exited 1');
    const hidden = await put(oid, a.id, { render_id: R_HIDDEN });
    expect([hidden.status, hidden.body.code]).toEqual([409, 'REEL_HIDDEN']);
    expect((await put(oid, a.id, { render_id: R_HIDDEN }, '?confirm=1')).status).toBe(200);
    expect((await call('get', `/${oid}/items/${a.id}`)).body.reel).toMatchObject({ state: 'ready', hidden: true });
  });
  it('the same Reel in another objective is not asked about; in the same objective it names the other post', async () => {
    const o1 = await mk(); const o2 = await mk();
    const a = await mkReelPost(o1); const b = await mkReelPost(o1); const c = await mkReelPost(o2);
    expect((await put(o1, a.id, { render_id: R_OTHER })).status).toBe(200);
    expect((await put(o2, c.id, { render_id: R_OTHER })).status).toBe(200);
    const dup = await put(o1, b.id, { render_id: R_OTHER });
    expect([dup.status, dup.body.code, dup.body.item_ids]).toEqual([409, 'REEL_DUPLICATE_IN_OBJECTIVE', [a.id]]);
    expect((await put(o1, a.id, { render_id: R_OTHER, audio_id: '9' })).status).toBe(200); // the same post again is not a duplicate
  });
  it('two PUTs with the same expected_updated_at: the second gets STALE and nothing is written', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    const seen = (await call('get', `/${oid}/items/${a.id}`)).body.updated_at;
    const first = await put(oid, a.id, { render_id: RENDER, expected_updated_at: seen });
    expect(first.status).toBe(200);
    expect(first.body.item_updated_at).not.toBe(seen);
    const second = await put(oid, a.id, { render_id: R_OTHER, expected_updated_at: seen });
    expect([second.status, second.body.code]).toEqual([409, 'STALE']);
    expect(second.body.current.reel.render_id).toBe(RENDER);
    expect((await call('get', `/${oid}/items/${a.id}`)).body.reel.render_id).toBe(RENDER);
  });
  it('a Reel change makes an open caption editor stale; no version sent keeps the old behaviour', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    const seen = (await call('get', `/${oid}/items/${a.id}`)).body.updated_at;
    expect((await put(oid, a.id, { render_id: RENDER })).status).toBe(200);
    expect((await call('patch', `/${oid}/items/${a.id}`, { caption: 'late', expected_updated_at: seen })).body.code).toBe('STALE');
    expect((await put(oid, a.id, { render_id: RENDER, expected_updated_at: 'not a date' })).status).toBe(400);
  });
  it('DELETE takes the Reel off a draft and answers the removed row; Undo is a PUT of it', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    await put(oid, a.id, { render_id: RENDER, audio_id: '777', audio_volume: 60, video_volume: 40, cover_ms: 1000 });
    const seen = (await call('get', `/${oid}/items/${a.id}`)).body.updated_at;
    const del = await call('delete', `/${oid}/items/${a.id}/reel?expected_updated_at=${encodeURIComponent(seen)}`);
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ render_id: RENDER, audio_id: '777', audio_volume: 60, cover_ms: 1000 });
    expect(del.body.item_updated_at).not.toBe(seen);
    const after = (await call('get', `/${oid}/items/${a.id}`)).body;
    expect(after.reel).toBeNull();
    expect((await call('delete', `/${oid}/items/${a.id}/reel`)).status).toBe(404);
    expect((await call('get', `/${oid}/items/${a.id}/history`)).status).toBeLessThan(500);
    expect((await put(oid, a.id, { render_id: RENDER, audio_id: '777', audio_volume: 60, video_volume: 40, cover_ms: 1000 })).status).toBe(200);
    expect((await call('delete', `/${oid}/items/${a.id}/reel?expected_updated_at=${encodeURIComponent(seen)}`)).body.code).toBe('STALE');
  });
  it('DELETE: not after the post left draft, not on a photo post, and a reader gets 403; so does a PUT', async () => {
    const oid = await mk();
    const a = await mkReelPost(oid);
    await put(oid, a.id, { render_id: RENDER });
    expect((await call('delete', `/${oid}/items/${a.id}/reel`, undefined, 'volunteer')).status).toBe(403);
    expect((await put(oid, a.id, { render_id: RENDER }, '', 'volunteer')).status).toBe(403);
    expect((await request(app).delete(`/objectives/${oid}/items/${a.id}/reel`)).status).toBe(401);
    const photo = (await call('post', `/${oid}/items`, { kind: 'image', channels: ['facebook'], caption: 'x' })).body.id;
    expect((await call('delete', `/${oid}/items/${photo}/reel`)).status).toBe(409);
    expect((await call('post', `/${oid}/items/${a.id}/submit`)).status).toBe(200);
    expect((await call('delete', `/${oid}/items/${a.id}/reel`)).body.code).toBe('INVALID_STATE');
    expect((await put(oid, a.id, { render_id: R_OTHER })).status).toBe(409);
  });
});
