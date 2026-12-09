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

import { mintServiceToken } from '@frys/auth-middleware';
import { createCampaignsRouter } from '../src/routes/campaigns';
import { createInternalRouter } from '../src/routes/internal';
import { fireScheduledPost } from '../src/fire';
import { awsScheduler, scheduleName, FIRE_SOURCE } from '../src/scheduler';
import type { PublishRequest, PublishResponse, PublisherClient, ReelViewUrl, StudioClient } from '../src/clients';
import type { SchedulerPort } from '../src/scheduler';

const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const VARIANT = '11111111-1111-4111-8111-111111111111';
const VARIANT2 = '22222222-2222-4222-8222-222222222222';
const RENDER = '66666666-6666-4666-8666-666666666666';
const KEY = 'k'.repeat(40);
const NOPE = '99999999-9999-4999-8999-999999999999';

const studio: StudioClient = {
  async viewUrl(id) { return { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/${id}.jpg`, width: 1080, height: 1080 }; },
  async reelViewUrl(id): Promise<ReelViewUrl> { return { ok: true, url: `https://reel.example/${id}.mp4`, storage_key: `reels/${id}.mp4`, width: 1080, height: 1920, duration_ms: 15000 }; },
};

let pg: PGlite;
let app: express.Express;
let publishCalls: { req: PublishRequest; auth: string }[];
let publishImpl: (r: PublishRequest) => Promise<PublishResponse>;
let timers: { op: 'set' | 'remove'; campaign: string; channel: string; post?: string }[];
let removeFails = false;

const publisher: PublisherClient = {
  publish: async (r, auth) => { publishCalls.push({ req: r, auth }); return publishImpl(r); },
};
const scheduler: SchedulerPort = {
  async set(campaign, channel, _at, post) { timers.push({ op: 'set', campaign, channel, post }); },
  async remove(campaign, channel, post) { if (removeFails) throw new Error('scheduler down'); timers.push({ op: 'remove', campaign, channel, post }); },
};
const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };
const published = (channel = 'facebook'): PublishResponse => ({ status: 201, body: { dry_run: false, posts: [{ channel, status: 'published' }] } });
const fireDeps = () => ({ db, studio, publisher, serviceKey: KEY, scheduler });

beforeAll(() => { process.env.SCHEDULER_SERVICE_KEY = KEY; });
beforeEach(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  publishCalls = [];
  timers = [];
  removeFails = false;
  publishImpl = async (r) => (r.dry_run ? { status: 200, body: { dry_run: true, posts: [{ status: 'dry_run' }] } } : published(r.targets[0]));
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' }, scheduler }));
  app.use('/internal', createInternalRouter({ db }));
});
afterEach(async () => { jest.restoreAllMocks(); await pg.close(); });

const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, roles = 'marketing_manager') => {
  const r = request(app)[method](`/campaigns${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles);
  return body ? r.send(body) : r;
};
const input = { name: 'C', objective: 'awareness', media_type: 'free', flight_start: '2026-12-01', flight_end: '2026-12-31', goal_metric: 'reach', goal_value: 1, caption: 'Campaign caption', targets: ['facebook'] };
const rows = async (sql: string, p: unknown[] = []) => (await pg.query<any>(sql, p)).rows;
const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** An approved campaign whose own post has one photo (channel facebook), and optionally one extra image post (instagram). */
async function approved(withExtra = false): Promise<{ id: string; post?: string }> {
  const id = (await call('post', '', input)).body.id;
  await call('post', `/${id}/assets`, { asset_variant_id: VARIANT });
  let post: string | undefined;
  if (withExtra) {
    post = (await call('post', `/${id}/posts`, { kind: 'image', channels: ['instagram'], caption: 'Extra caption' })).body.id;
    expect((await call('post', `/${id}/posts/${post}/assets`, { asset_variant_id: VARIANT2 })).status).toBe(201);
  }
  await pg.query(`UPDATE campaigns SET status = 'approved' WHERE id = $1`, [id]);
  return { id, post };
}
/** Posts are only edited on a draft: step the campaign back for a moment, then approve it again. */
async function whileDraft<T>(id: string, fn: () => Promise<T>): Promise<T> {
  await pg.query(`UPDATE campaigns SET status = 'draft' WHERE id = $1`, [id]);
  try { return await fn(); } finally { await pg.query(`UPDATE campaigns SET status = 'approved' WHERE id = $1`, [id]); }
}
const legacyDue = (id: string, state = 'scheduled', extra = '') =>
  pg.query(`INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, dry_run, scheduled_by ${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ($1, 'facebook', NOW() - INTERVAL '1 minute', $2, FALSE, $3 ${extra ? ', ' + extra.split('=')[1] : ''})`, [id, state, MANAGER]);
const extraDue = (post: string, id: string, dryRun = false) =>
  pg.query(`INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by) VALUES ($1, 'instagram', $2, NOW() - INTERVAL '1 minute', 'scheduled', $3, $4)`, [post, id, dryRun, MANAGER]);

describe('P5: an in-flight legacy schedule fires exactly once', () => {
  it('a timer made before posts existed (no post_id) posts once, with the legacy key, however often it fires', async () => {
    const { id } = await approved();
    await legacyDue(id);
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' })).toBe('posted');
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' })).toBe('skipped:not_scheduled');
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook', post_id: id })).toBe('skipped:not_scheduled');
    expect(publishCalls).toHaveLength(1);
    expect(publishCalls[0].req.idempotency_key).toBe(`${id}:facebook:1`); // unchanged: post id = campaign id
    expect(publishCalls[0].req.post_id).toBeUndefined();
    expect((await rows('SELECT state FROM campaign_schedules WHERE campaign_id = $1', [id]))[0].state).toBe('done');
  });

  it('two fires at the same moment (old and new payload shape) still make one Publisher call', async () => {
    const { id } = await approved();
    await legacyDue(id);
    const out = await Promise.all([
      fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' }),
      fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook', post_id: id }),
      fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook', post_id: id.toUpperCase() }),
    ]);
    expect(out.filter((x) => x === 'posted')).toHaveLength(1);
    expect(publishCalls).toHaveLength(1);
  });

  it('a schedule that is already firing is not claimed again', async () => {
    const { id } = await approved();
    await legacyDue(id, 'firing');
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' })).toBe('skipped:not_scheduled');
    expect(publishCalls).toHaveLength(0);
  });

  it('the copy made by the backfill (campaign_post_schedules, post id = campaign id) never fires on its own', async () => {
    const { id } = await approved();
    await legacyDue(id);
    await pg.query(`INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by) SELECT campaign_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by FROM campaign_schedules`);
    await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook', post_id: id });
    await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' });
    expect(publishCalls).toHaveLength(1);
    expect((await rows('SELECT state FROM campaign_post_schedules WHERE post_id = $1', [id]))[0].state).toBe('scheduled'); // inert snapshot
  });

  it('an unknown outcome retries with the SAME key, so the Publisher cannot post twice', async () => {
    const { id } = await approved();
    await legacyDue(id);
    publishImpl = async () => { throw new Error('timeout'); };
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' })).toBe('unknown');
    await pg.query(`UPDATE campaign_schedules SET state = 'scheduled' WHERE campaign_id = $1`, [id]); // the manager sets it again
    publishImpl = async (r) => published(r.targets[0]);
    await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' });
    expect(publishCalls.map((c) => c.req.idempotency_key)).toEqual([`${id}:facebook:1`, `${id}:facebook:1`]);
  });

  it('a timer name made for the campaign own post is the old name', () => {
    expect(scheduleName(NOPE, 'facebook')).toBe(`post-${NOPE}-facebook`);
  });

  it('the AWS timer for the own post has the old payload; an extra post adds post_id and its own name', async () => {
    const sent: any[] = [];
    const s = awsScheduler({ group: 'g', roleArn: 'r', targetArn: 't' }, { send: async (c: any) => { sent.push(c.input); return {}; } } as any);
    await s.set(NOPE, 'facebook', new Date('2026-12-05T17:00:00Z'));
    await s.set(NOPE, 'facebook', new Date('2026-12-05T17:00:00Z'), NOPE); // post id = campaign id: still the old shape
    await s.set(NOPE, 'instagram', new Date('2026-12-05T17:00:00Z'), VARIANT);
    expect(sent[0].Name).toBe(`post-${NOPE}-facebook`);
    expect(JSON.parse(sent[0].Target.Input)).toEqual({ source: FIRE_SOURCE, campaign_id: NOPE, channel: 'facebook' });
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2].Name).toBe(`post-${VARIANT}-instagram`);
    expect(JSON.parse(sent[2].Target.Input)).toEqual({ source: FIRE_SOURCE, campaign_id: NOPE, channel: 'instagram', post_id: VARIANT });
  });
});

describe('P5: an extra post fires once, from its own content', () => {
  it('posts the extra post caption and photo with key post:channel:attempt, once', async () => {
    const { id, post } = await approved(true);
    await extraDue(post!, id);
    const ev = { campaign_id: id, post_id: post, channel: 'instagram' };
    expect(await Promise.all([fireScheduledPost(fireDeps(), ev), fireScheduledPost(fireDeps(), ev)])).toContain('posted');
    expect(publishCalls).toHaveLength(1);
    const sent = publishCalls[0].req;
    expect(sent).toMatchObject({ campaign_id: id, post_id: post, caption: 'Extra caption', targets: ['instagram'], idempotency_key: `${post}:instagram:1` });
    expect(sent.variants.map((v) => v.variant_id)).toEqual([VARIANT2]);
    expect(await fireScheduledPost(fireDeps(), ev)).toBe('skipped:not_scheduled');
    expect(publishCalls).toHaveLength(1);
  });

  it('the campaign becomes posted only when its own post and every extra post are done', async () => {
    const { id, post } = await approved(true);
    await extraDue(post!, id);
    await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: post, channel: 'instagram' });
    expect((await rows('SELECT status FROM campaigns WHERE id = $1', [id]))[0].status).toBe('approved');
    await legacyDue(id);
    await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' });
    expect((await rows('SELECT status FROM campaigns WHERE id = $1', [id]))[0].status).toBe('posted');
  });

  it('the legacy post done first leaves the campaign approved until the extra post is done', async () => {
    const { id, post } = await approved(true);
    await legacyDue(id);
    await fireScheduledPost(fireDeps(), { campaign_id: id, channel: 'facebook' });
    expect((await rows('SELECT status FROM campaigns WHERE id = $1', [id]))[0].status).toBe('approved');
    await extraDue(post!, id);
    await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: post, channel: 'instagram' });
    expect((await rows('SELECT status FROM campaigns WHERE id = $1', [id]))[0].status).toBe('posted');
  });

  it('a campaign that is no longer approved cancels the fire and posts nothing', async () => {
    const { id, post } = await approved(true);
    await extraDue(post!, id);
    await pg.query(`UPDATE campaigns SET status = 'draft' WHERE id = $1`, [id]);
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: post, channel: 'instagram' })).toBe('skipped:not_approved');
    expect(publishCalls).toHaveLength(0);
    expect((await rows('SELECT state FROM campaign_post_schedules WHERE post_id = $1', [post]))[0].state).toBe('cancelled');
  });

  it('a deleted or foreign post fires nothing', async () => {
    const { id } = await approved(true);
    await extraDue(NOPE, id);
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: NOPE, channel: 'instagram' })).toBe('skipped:not_approved');
    expect(publishCalls).toHaveLength(0);
  });

  it('a timer that fires early puts the extra post timer back with its post id', async () => {
    const { id, post } = await approved(true);
    await pg.query(`INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by) VALUES ($1, 'instagram', $2, NOW() + INTERVAL '1 day', 'scheduled', FALSE, $3)`, [post, id, MANAGER]);
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: post, channel: 'instagram' })).toBe('skipped:too_early');
    expect(timers).toEqual([{ op: 'set', campaign: id, channel: 'instagram', post }]);
  });

  it('an extra Reel post sends its own reel and the Publisher 202 keeps the row firing', async () => {
    const { id } = await approved();
    const post = await whileDraft(id, async () => {
      const pid = (await call('post', `/${id}/posts`, { kind: 'reel', channels: ['instagram'], caption: 'Reel caption' })).body.id;
      expect((await call('put', `/${id}/posts/${pid}/reel`, { render_id: RENDER, audio_id: '55', audio_volume: 60, video_volume: 40 })).status).toBe(200);
      return pid as string;
    });
    await extraDue(post, id);
    publishImpl = async () => ({ status: 202, body: { status: 'processing', posts: [{ channel: 'instagram', status: 'pending' }] } });
    expect(await fireScheduledPost(fireDeps(), { campaign_id: id, post_id: post, channel: 'instagram' })).toBe('processing');
    expect(publishCalls[0].req).toMatchObject({ post_id: post, kind: 'reel', reel: { render_id: RENDER, audio: { audio_id: '55' } } });
    expect((await rows('SELECT state, result FROM campaign_post_schedules WHERE post_id = $1', [post]))[0]).toMatchObject({ state: 'firing', result: { reel_job: true } });
    // the Publisher settles it through the internal route, naming the post
    const token = mintServiceToken(MANAGER, id, KEY);
    const settled = await request(app).post(`/internal/schedules/${id}/instagram/settle`).set('authorization', `Bearer ${token}`).send({ state: 'done', post_id: post, result: { ok: 1 } });
    expect(settled.body).toEqual({ settled: true });
    expect((await rows('SELECT state FROM campaign_post_schedules WHERE post_id = $1', [post]))[0].state).toBe('done');
    // a repeat settle changes nothing, and a settle for the wrong post changes nothing
    expect((await request(app).post(`/internal/schedules/${id}/instagram/settle`).set('authorization', `Bearer ${token}`).send({ state: 'done', post_id: post })).body).toEqual({ settled: false });
    expect((await request(app).post(`/internal/schedules/${id}/instagram/settle`).set('authorization', `Bearer ${token}`).send({ state: 'done', post_id: 'nope' })).status).toBe(400);
  });
});

describe('P5: routes for an extra post', () => {
  it.each([
    `/${NOPE}/posts/${NOPE}/schedule`, `/${NOPE}/posts/${NOPE}/post-now`,
  ])('OPTIONS %s answers 204 with no sign-in', async (path) => {
    expect((await request(app).options(`/campaigns${path}`)).status).toBe(204);
  });

  it('schedule: set, read, change, cancel. The timer carries the post id', async () => {
    const { id, post } = await approved(true);
    const put = await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) }, dry_run: false });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject([{ post_id: post, channel: 'instagram', state: 'scheduled', dry_run: false }]);
    expect(timers).toEqual([{ op: 'set', campaign: id, channel: 'instagram', post }]);
    expect((await call('get', `/${id}/posts/${post}/schedule`)).body.data).toHaveLength(1);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(60) } })).body.data[0].dry_run).toBe(true);
    const del = await call('delete', `/${id}/posts/${post}/schedule`);
    expect(del.status).toBe(200);
    expect(del.body.data[0].state).toBe('cancelled');
    expect(timers.at(-1)).toEqual({ op: 'remove', campaign: id, channel: 'instagram', post });
    expect((await call('delete', `/${id}/posts/${post}/schedule`)).status).toBe(404);
    // the legacy schedule table was never touched
    expect(await rows('SELECT 1 FROM campaign_schedules WHERE campaign_id = $1', [id])).toHaveLength(0);
  });

  it('schedule refuses: legacy post, wrong channels, unapproved, incomplete post, unknown post, volunteer', async () => {
    const { id, post } = await approved(true);
    const legacy = await call('put', `/${id}/posts/${id}/schedule`, { times: { instagram: iso(30) } });
    expect([legacy.status, legacy.body.code]).toEqual([409, 'LEGACY_POST']);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { facebook: iso(30) } })).status).toBe(400);
    expect((await call('put', `/${id}/posts/${NOPE}/schedule`, { times: { instagram: iso(30) } })).status).toBe(404);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) } }, 'volunteer')).status).toBe(403);
    const empty = await whileDraft(id, async () => (await call('post', `/${id}/posts`, { kind: 'image', channels: ['instagram'], caption: 'x' })).body.id as string);
    expect((await call('put', `/${id}/posts/${empty}/schedule`, { times: { instagram: iso(30) } })).body.code).toBe('INCOMPLETE');
    await pg.query(`UPDATE campaigns SET status = 'pending_approval' WHERE id = $1`, [id]);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) } })).body.code).toBe('INVALID_STATE');
    expect(timers).toHaveLength(0);
  });

  it('a schedule is not changed while it is firing or after it posted for real', async () => {
    const { id, post } = await approved(true);
    await extraDue(post!, id);
    await pg.query(`UPDATE campaign_post_schedules SET state = 'firing', fired_at = NOW() WHERE post_id = $1`, [post]);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) } })).body.code).toBe('IN_PROGRESS');
    await pg.query(`UPDATE campaign_post_schedules SET state = 'done', dry_run = FALSE WHERE post_id = $1`, [post]);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) } })).body.code).toBe('ALREADY_POSTED');
    await pg.query(`UPDATE campaign_post_schedules SET state = 'unknown' WHERE post_id = $1`, [post]);
    expect((await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) } })).body.code).toBe('UNKNOWN_OUTCOME');
  });

  it('post now: a dry run by default, then a real post once, and never twice', async () => {
    const { id, post } = await approved(true);
    const dry = await call('post', `/${id}/posts/${post}/post-now`, {});
    expect(dry.status).toBe(200);
    expect(dry.body.results).toEqual({ instagram: 'dry_run_done' });
    expect(publishCalls[0].req).toMatchObject({ dry_run: true, post_id: post });
    expect(publishCalls[0].auth).toBe('Bearer x'); // the caller's own token
    const real = await call('post', `/${id}/posts/${post}/post-now`, { dry_run: false });
    expect(real.body.results).toEqual({ instagram: 'posted' });
    expect(publishCalls).toHaveLength(2);
    expect(publishCalls[1].req.idempotency_key).toMatch(new RegExp(`^${post}:instagram:\\d+$`));
    const again = await call('post', `/${id}/posts/${post}/post-now`, { dry_run: false });
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_POSTED']);
    expect(publishCalls).toHaveLength(2);
  });

  it('post now refuses a post that has a schedule, and a non-boolean dry_run', async () => {
    const { id, post } = await approved(true);
    await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) }, dry_run: false });
    expect((await call('post', `/${id}/posts/${post}/post-now`, { dry_run: false })).body.code).toBe('SCHEDULED');
    expect((await call('post', `/${id}/posts/${post}/post-now`, { dry_run: 'no' })).status).toBe(400);
    expect(publishCalls).toHaveLength(0);
  });

  it('post now with an unknown answer keeps the row unknown and a retry is refused until a person checks', async () => {
    const { id, post } = await approved(true);
    publishImpl = async () => { throw new Error('timeout'); };
    expect((await call('post', `/${id}/posts/${post}/post-now`, { dry_run: false })).body.results).toEqual({ instagram: 'unknown' });
    publishImpl = async (r) => published(r.targets[0]);
    expect((await call('post', `/${id}/posts/${post}/post-now`, { dry_run: false })).body.code).toBe('SCHEDULED');
    expect(publishCalls).toHaveLength(1);
  });

  it('GET schedule of the campaign own post reads the legacy table', async () => {
    const { id } = await approved();
    await legacyDue(id);
    const r = await call('get', `/${id}/posts/${id}/schedule`);
    expect(r.body.data).toMatchObject([{ post_id: id, campaign_id: id, channel: 'facebook', state: 'scheduled' }]);
  });
});

describe('P5: revise with extra posts', () => {
  it('cancels the scheduled extra post and removes its timer', async () => {
    const { id, post } = await approved(true);
    await call('put', `/${id}/posts/${post}/schedule`, { times: { instagram: iso(30) }, dry_run: false });
    timers = [];
    const res = await call('post', `/${id}/revise`);
    expect(res.status).toBe(200);
    expect((await rows('SELECT state FROM campaign_post_schedules WHERE post_id = $1', [post]))[0].state).toBe('cancelled');
    expect(timers).toEqual([{ op: 'remove', campaign: id, channel: 'instagram', post }]);
  });

  it('refuses when an extra post went out for real, is firing, or is unknown', async () => {
    const { id, post } = await approved(true);
    await extraDue(post!, id);
    await pg.query(`UPDATE campaign_post_schedules SET state = 'done', dry_run = FALSE WHERE post_id = $1`, [post]);
    expect((await call('post', `/${id}/revise`)).body.code).toBe('ALREADY_POSTED');
    await pg.query(`UPDATE campaign_post_schedules SET state = 'firing', fired_at = NOW() WHERE post_id = $1`, [post]);
    expect((await call('post', `/${id}/revise`)).body.code).toBe('IN_PROGRESS');
    await pg.query(`UPDATE campaign_post_schedules SET state = 'unknown' WHERE post_id = $1`, [post]);
    expect((await call('post', `/${id}/revise`)).body.code).toBe('UNKNOWN_OUTCOME');
    expect((await rows('SELECT status FROM campaigns WHERE id = $1', [id]))[0].status).toBe('approved');
  });
});
