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
import { parseReelInput } from '../src/reel';
import { studioClient } from '../src/clients';
import type { PublishRequest, PublishResponse, PublisherClient, ReelViewUrl, StudioClient } from '../src/clients';

const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const RENDER = '66666666-6666-4666-8666-666666666666';
const SHORT = '77777777-7777-4777-8777-777777777777';
const WRONG_SIZE = '88888888-8888-4888-8888-888888888888';
const PENDING = '99999999-9999-4999-8999-999999999999';
const GHOST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = 'k'.repeat(40);

describe('reel campaigns', () => {
  let pg: PGlite;
  let app: express.Express;
  let publishCalls: { req: PublishRequest; auth: string }[];
  let publishImpl: (r: PublishRequest) => Promise<PublishResponse>;
  let imageLookups: number;
  const OLD_KEY = process.env.SCHEDULER_SERVICE_KEY;

  const studio: StudioClient = {
    async viewUrl(id) {
      imageLookups++;
      return { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/${id}.jpg`, width: 1080, height: 1080 };
    },
    async reelViewUrl(id): Promise<ReelViewUrl> {
      if (id === GHOST) return { ok: false, kind: 'not_found', message: 'Reel does not exist' };
      if (id === PENDING) return { ok: false, kind: 'not_ready', message: 'Reel is not complete' };
      const [width, height, duration_ms] = id === SHORT ? [1080, 1920, 2000] : id === WRONG_SIZE ? [1080, 1080, 10000] : [1080, 1920, 15000];
      return { ok: true, url: `https://reel.example/${id}.mp4?sig=1`, storage_key: `reels/${id}.mp4`, width, height, duration_ms };
    },
  };
  const publisher: PublisherClient = {
    publish: async (r, auth) => {
      publishCalls.push({ req: r, auth });
      return publishImpl(r);
    },
  };
  const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };
  const processing = (): PublishResponse => ({ status: 202, body: { status: 'processing', posts: [{ channel: 'instagram', status: 'pending' }] } });

  beforeAll(() => {
    process.env.SCHEDULER_SERVICE_KEY = KEY;
  });
  afterAll(() => {
    if (OLD_KEY === undefined) delete process.env.SCHEDULER_SERVICE_KEY;
    else process.env.SCHEDULER_SERVICE_KEY = OLD_KEY;
  });
  beforeEach(async () => {
    pg = new PGlite();
    for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
      await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
    }
    publishCalls = [];
    imageLookups = 0;
    publishImpl = async (r) => (r.dry_run ? { status: 200, body: { dry_run: true, posts: [{ status: 'dry_run' }] } } : processing());
    app = express();
    app.use(express.json());
    app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' } }));
    app.use('/internal', createInternalRouter({ db }));
  });
  afterEach(() => pg.close());

  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, roles = 'marketing_manager') => {
    const r = request(app)[method](`/campaigns${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles);
    return body ? r.send(body) : r;
  };
  const input = { name: 'Reel', objective: 'awareness', media_type: 'free', flight_start: '2026-12-01', flight_end: '2026-12-31', goal_metric: 'reach', goal_value: 1, caption: 'Hi', targets: ['instagram'] };
  const reelBody = { render_id: RENDER, audio_id: '12345', audio_title: 'Song', audio_artist: 'Band', audio_duration_ms: 30000, audio_volume: 80, video_volume: 20 };

  async function reelDraft(extra: object = {}): Promise<string> {
    const res = await call('post', '', { ...input, post_kind: 'reel', ...extra });
    expect(res.status).toBe(201);
    return res.body.id;
  }
  async function approvedReel(targets = ['instagram']): Promise<string> {
    const id = await reelDraft({ targets });
    expect((await call('put', `/${id}/reel`, reelBody)).status).toBe(200);
    await pg.query(`UPDATE campaigns SET status = 'approved' WHERE id = $1`, [id]);
    return id;
  }
  const sched = (id: string, channel: string, minutesAgo: number, result: object | null) =>
    pg.query(
      `INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, dry_run, scheduled_by, attempts, fired_at, result)
       VALUES ($1, $2, NOW(), 'firing', FALSE, $3, 1, NOW() - ($4 || ' minutes')::interval, $5::jsonb)
       ON CONFLICT (campaign_id, channel) DO UPDATE SET state = 'firing', fired_at = EXCLUDED.fired_at, result = EXCLUDED.result`,
      [id, channel, MANAGER, String(minutesAgo), result === null ? null : JSON.stringify(result)]
    );
  const schedRow = async (id: string, channel: string) => (await pg.query<any>('SELECT * FROM campaign_schedules WHERE campaign_id = $1 AND channel = $2', [id, channel])).rows[0];
  const settle = (id: string, channel: string, body: object, token = mintServiceToken(MANAGER, id, KEY)) =>
    request(app).post(`/internal/schedules/${id}/${channel}/settle`).set('authorization', `Bearer ${token}`).send(body);

  describe('PUT and GET /campaigns/:id/reel', () => {
    it('saves a reel and reads it back', async () => {
      const id = await reelDraft();
      const put = await call('put', `/${id}/reel`, reelBody);
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({ campaign_id: id, render_id: RENDER, audio_id: '12345', audio_volume: 80, video_volume: 20, share_to_feed: true, is_ai_generated: false });
      expect((await call('get', `/${id}/reel`)).body.render_id).toBe(RENDER);
      expect((await call('get', `/${id}`)).body.post_kind).toBe('reel');
    });
    it('a second PUT replaces the first, and no audio clears the volumes', async () => {
      const id = await reelDraft();
      await call('put', `/${id}/reel`, reelBody);
      const res = await call('put', `/${id}/reel`, { render_id: RENDER, audio_volume: 50 });
      expect(res.body).toMatchObject({ audio_id: null, audio_volume: null, video_volume: null });
      expect((await pg.query('SELECT 1 FROM campaign_reels WHERE campaign_id = $1', [id])).rows).toHaveLength(1);
    });
    it('defaults both volumes to 100 when a track is set without them', () => {
      expect(parseReelInput({ render_id: RENDER, audio_id: '1' })).toMatchObject({ values: { audio_volume: 100, video_volume: 100 } });
    });
    it('refuses bad input', async () => {
      const id = await reelDraft();
      for (const bad of [{}, { render_id: 'x' }, { ...reelBody, audio_volume: 0 }, { ...reelBody, video_volume: 101 }, { ...reelBody, audio_id: 'a b' }, { ...reelBody, share_to_feed: 'yes' }, { ...reelBody, cover_ms: 99999999 }]) {
        expect((await call('put', `/${id}/reel`, bad)).status).toBe(400);
      }
    });
    it('checks the render with Asset Studio: missing, unfinished, too short, wrong size, cover past the end', async () => {
      const id = await reelDraft();
      expect((await call('put', `/${id}/reel`, { render_id: GHOST })).status).toBe(400);
      expect((await call('put', `/${id}/reel`, { render_id: PENDING })).status).toBe(400);
      expect((await call('put', `/${id}/reel`, { render_id: SHORT })).status).toBe(422);
      expect((await call('put', `/${id}/reel`, { render_id: WRONG_SIZE })).status).toBe(422);
      expect((await call('put', `/${id}/reel`, { render_id: RENDER, cover_ms: 20000 })).status).toBe(400);
      expect((await call('get', `/${id}/reel`)).status).toBe(404);
    });
    it('refuses an image campaign, a campaign that is not a draft, and a volunteer', async () => {
      const image = (await call('post', '', input)).body.id;
      expect((await call('put', `/${image}/reel`, reelBody)).status).toBe(409);
      const id = await reelDraft();
      await call('put', `/${id}/reel`, reelBody);
      await pg.query(`UPDATE campaigns SET status = 'pending_approval' WHERE id = $1`, [id]);
      expect((await call('put', `/${id}/reel`, { render_id: RENDER })).status).toBe(409);
      expect((await call('put', `/${id}/reel`, reelBody, 'volunteer')).status).toBe(403);
      const stranger = await request(app).get(`/campaigns/${id}/reel`).set('authorization', 'Bearer x').set('x-test-roles', 'volunteer').set('x-test-oid', '00000000-0000-4000-8000-0000000000bb');
      expect(stranger.status).toBe(404); // not the owner: invisible
    });
    it('refuses an unknown post_kind, and a kind change once content is attached', async () => {
      expect((await call('post', '', { ...input, post_kind: 'story' })).status).toBe(400);
      const id = await reelDraft();
      await call('put', `/${id}/reel`, reelBody);
      expect((await call('patch', `/${id}`, { post_kind: 'image' })).status).toBe(409);
    });
    it('refuses image assets on a reel campaign, and deleting the campaign removes the reel', async () => {
      const id = await reelDraft();
      expect((await call('post', `/${id}/assets`, { asset_variant_id: '11111111-1111-4111-8111-111111111111' })).status).toBe(409);
      await call('put', `/${id}/reel`, reelBody);
      expect((await call('delete', `/${id}`)).status).toBe(204);
      expect((await pg.query('SELECT 1 FROM campaign_reels')).rows).toHaveLength(0);
    });
  });

  describe('submit', () => {
    it('needs a reel, and never runs the Instagram image check', async () => {
      const id = await reelDraft();
      const none = await call('post', `/${id}/submit`);
      expect(none.status).toBe(409);
      expect(none.body.message).toContain('a reel');
      await call('put', `/${id}/reel`, reelBody);
      const ok = await call('post', `/${id}/submit`);
      expect(ok.status).toBe(200);
      expect(ok.body.status).toBe('pending_approval');
      expect(imageLookups).toBe(0);
    });
    it('refuses when the render is no longer complete', async () => {
      const id = await reelDraft();
      await call('put', `/${id}/reel`, reelBody);
      await pg.query(`UPDATE campaign_reels SET render_id = $2 WHERE campaign_id = $1`, [id, PENDING]);
      const res = await call('post', `/${id}/submit`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INCOMPLETE');
    });
  });

  describe('post now', () => {
    it('a dry run sends the reel payload with no variants', async () => {
      const id = await approvedReel();
      const res = await call('post', `/${id}/post-now`, { dry_run: true });
      expect(res.status).toBe(200);
      const sent = publishCalls[0].req;
      expect(sent).toMatchObject({ kind: 'reel', variants: [], dry_run: true, targets: ['instagram'] });
      expect(sent.reel).toEqual({
        render_id: RENDER,
        video_url: `https://reel.example/${RENDER}.mp4?sig=1`,
        storage_key: `reels/${RENDER}.mp4`,
        audio: { audio_id: '12345', audio_volume: 80, video_volume: 20 },
        share_to_feed: true,
        is_ai_generated: false,
      });
    });
    it('a real post answered 202 stays in flight, marked as a reel job, then the settle call finishes it', async () => {
      const id = await approvedReel();
      const res = await call('post', `/${id}/post-now`, { dry_run: false });
      expect(res.status).toBe(202);
      expect(publishCalls[0].req.idempotency_key).toBe(`${id}:1`);
      const c = (await pg.query<any>('SELECT status, publish_state, publish_result FROM campaigns WHERE id = $1', [id])).rows[0];
      expect(c).toMatchObject({ status: 'approved', publish_state: 'in_flight' });
      expect(c.publish_result.reel_job).toBe(true);
      expect((await call('post', `/${id}/post-now`, { dry_run: false })).status).toBe(409); // still in flight
      const s = await settle(id, 'post_now', { state: 'done', result: { posts: [{ channel: 'instagram', status: 'published' }] } });
      expect(s.body).toEqual({ settled: true });
      expect((await pg.query<any>('SELECT status, publish_state FROM campaigns WHERE id = $1', [id])).rows[0]).toMatchObject({ status: 'posted', publish_state: null });
      expect((await settle(id, 'post_now', { state: 'done' })).body).toEqual({ settled: false }); // a repeat does nothing
    });
    it('a reel in flight is not stale after 10 minutes but is after 31', async () => {
      const id = await approvedReel();
      await call('post', `/${id}/post-now`, { dry_run: false });
      await pg.query(`UPDATE campaigns SET publish_started_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [id]);
      expect((await call('post', `/${id}/post-now`, { dry_run: false })).status).toBe(409);
      await pg.query(`UPDATE campaigns SET publish_started_at = NOW() - INTERVAL '31 minutes' WHERE id = $1`, [id]);
      expect((await call('post', `/${id}/post-now`, { dry_run: false })).status).toBe(202);
      expect(publishCalls[1].req.idempotency_key).toBe(`${id}:1`); // a stale one reuses the key
    });
    it('a failed settle returns the campaign to approved and failed', async () => {
      const id = await approvedReel();
      await call('post', `/${id}/post-now`, { dry_run: false });
      await settle(id, 'post_now', { state: 'failed', result: { message: 'Meta said no' } });
      expect((await pg.query<any>('SELECT status, publish_state FROM campaigns WHERE id = $1', [id])).rows[0]).toMatchObject({ status: 'approved', publish_state: 'failed' });
    });
  });

  describe('scheduled fire', () => {
    const fire = (id: string, channel = 'instagram') => fireScheduledPost({ db, studio, publisher, serviceKey: KEY }, { campaign_id: id, channel });
    const schedule = async (id: string, channel = 'instagram') =>
      pg.query(
        `INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, dry_run, scheduled_by) VALUES ($1, $2, NOW(), 'scheduled', FALSE, $3)`,
        [id, channel, MANAGER]
      );

    it('builds the reel payload, keeps the row firing as a reel job on 202', async () => {
      const id = await approvedReel();
      await schedule(id);
      expect(await fire(id)).toBe('processing');
      expect(publishCalls[0].req).toMatchObject({ kind: 'reel', variants: [], targets: ['instagram'], idempotency_key: `${id}:instagram:1`, dry_run: false });
      const r = await schedRow(id, 'instagram');
      expect(r.state).toBe('firing');
      expect(r.result.reel_job).toBe(true);
      expect(imageLookups).toBe(0);
    });
    it('fails the row, posting nothing, when the render is gone', async () => {
      const id = await approvedReel();
      await pg.query(`UPDATE campaign_reels SET render_id = $2 WHERE campaign_id = $1`, [id, GHOST]);
      await schedule(id);
      expect(await fire(id)).toBe('failed');
      expect(publishCalls).toHaveLength(0);
    });
    it('a reel campaign with no reel row fails as incomplete', async () => {
      const id = await reelDraft();
      await pg.query(`UPDATE campaigns SET status = 'approved' WHERE id = $1`, [id]);
      await schedule(id);
      expect(await fire(id)).toBe('failed');
      expect((await schedRow(id, 'instagram')).result.code).toBe('INCOMPLETE');
    });
  });

  describe('stale rule', () => {
    const list = async (id: string) => (await call('get', `/${id}/schedule`)).body.data[0];
    it('a firing row is unknown after 5 minutes, but a reel job waits 30', async () => {
      const id = await approvedReel();
      await sched(id, 'instagram', 10, null);
      expect((await list(id)).state).toBe('unknown');
      await sched(id, 'instagram', 10, { reel_job: true });
      expect((await list(id)).state).toBe('firing');
      await sched(id, 'instagram', 31, { reel_job: true });
      const r = await list(id);
      expect(r.state).toBe('unknown');
      expect((await schedRow(id, 'instagram')).reuse_key).toBe(true);
    });
    it('revise sees a reel job under 30 minutes as still posting', async () => {
      const id = await approvedReel();
      await sched(id, 'instagram', 10, { reel_job: true });
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IN_PROGRESS');
    });
  });

  describe('settle endpoint', () => {
    it('needs a scheduler token for this campaign', async () => {
      const id = await approvedReel();
      await sched(id, 'instagram', 1, { reel_job: true });
      const noAuth = await request(app).post(`/internal/schedules/${id}/instagram/settle`).send({ state: 'done' });
      expect(noAuth.status).toBe(401);
      expect((await settle(id, 'instagram', { state: 'done' }, 'not-a-token')).status).toBe(401);
      expect((await settle(id, 'instagram', { state: 'done' }, 'Bearer')).status).toBe(401);
      const expired = mintServiceToken(MANAGER, id, KEY, Date.now() - 10 * 60_000);
      expect((await settle(id, 'instagram', { state: 'done' }, expired)).status).toBe(401);
      const wrongKey = mintServiceToken(MANAGER, id, 'z'.repeat(40));
      expect((await settle(id, 'instagram', { state: 'done' }, wrongKey)).status).toBe(401);
      const other = mintServiceToken(MANAGER, '12345678-1234-4234-8234-123456789012', KEY);
      expect((await settle(id, 'instagram', { state: 'done' }, other)).status).toBe(403);
      expect((await schedRow(id, 'instagram')).state).toBe('firing'); // nothing changed
    });
    it('a normal user token is refused', async () => {
      const id = await approvedReel();
      const res = await request(app).post(`/internal/schedules/${id}/instagram/settle`).set('authorization', 'Bearer eyJhbGciOiJSUzI1NiJ9.e30.x').send({ state: 'done' });
      expect(res.status).toBe(401);
    });
    it('refuses bad input', async () => {
      const id = await approvedReel();
      expect((await settle(id, 'instagram', { state: 'posted' })).status).toBe(400);
      expect((await settle(id, 'instagram', { state: 'done', result: [1] })).status).toBe(400);
      expect((await settle(id, 'tiktok', { state: 'done' })).status).toBe(404);
    });
    it('done settles the channel, and the campaign is posted once every channel is done', async () => {
      const id = await approvedReel(['facebook', 'instagram']);
      await sched(id, 'facebook', 1, { reel_job: true });
      await sched(id, 'instagram', 1, { reel_job: true });
      expect((await settle(id, 'facebook', { state: 'done', result: { permalink: 'x' } })).body).toEqual({ settled: true });
      expect((await schedRow(id, 'facebook'))).toMatchObject({ state: 'done', reuse_key: false });
      expect((await pg.query<any>('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0].status).toBe('approved');
      await settle(id, 'instagram', { state: 'done' });
      expect((await pg.query<any>('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0].status).toBe('posted');
    });
    it('a repeat changes nothing, and a plain (non reel) firing row is never touched', async () => {
      const id = await approvedReel(['facebook', 'instagram']);
      await sched(id, 'facebook', 1, { reel_job: true });
      await sched(id, 'instagram', 1, { code: 'x' });
      await settle(id, 'facebook', { state: 'done' });
      expect((await settle(id, 'facebook', { state: 'failed' })).body).toEqual({ settled: false });
      expect((await schedRow(id, 'facebook')).state).toBe('done');
      expect((await settle(id, 'instagram', { state: 'done' })).body).toEqual({ settled: false });
      expect((await schedRow(id, 'instagram')).state).toBe('firing');
    });
    it('failed and unknown set the right flags, and a late done can still replace unknown', async () => {
      const id = await approvedReel();
      await sched(id, 'instagram', 1, { reel_job: true });
      await settle(id, 'instagram', { state: 'failed', result: { message: 'ERROR' } });
      expect(await schedRow(id, 'instagram')).toMatchObject({ state: 'failed', reuse_key: false });
      await sched(id, 'instagram', 1, { reel_job: true });
      await settle(id, 'instagram', { state: 'unknown' });
      expect(await schedRow(id, 'instagram')).toMatchObject({ state: 'unknown', reuse_key: true });
      await settle(id, 'instagram', { state: 'done' });
      expect((await schedRow(id, 'instagram')).state).toBe('done');
      expect((await pg.query<any>('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0].status).toBe('posted');
    });
  });
});

describe('studioClient.reelViewUrl', () => {
  const reply = (status: number, body?: unknown) => (async () => ({ status, ok: status < 300, json: async () => body })) as any;
  it('reads the link, size and length', async () => {
    const calls: string[] = [];
    const f = (async (url: string) => (calls.push(url), { status: 200, ok: true, json: async () => ({ url: 'u', storage_key: 'reels/x.mp4', width: 1080, height: 1920, duration_ms: 9000 }) })) as any;
    expect(await studioClient('https://studio.test/', f).reelViewUrl('abc', 'Bearer t')).toEqual({ ok: true, url: 'u', storage_key: 'reels/x.mp4', width: 1080, height: 1920, duration_ms: 9000 });
    expect(calls[0]).toBe('https://studio.test/reels/abc/view-url');
  });
  it('maps 404, 409, 403 and 500', async () => {
    const kinds = [404, 409, 403, 500].map((s) => studioClient('https://studio.test', reply(s)).reelViewUrl('a', 'Bearer t').then((r: any) => r.kind));
    expect(await Promise.all(kinds)).toEqual(['not_found', 'not_ready', 'forbidden', 'error']);
  });
});
