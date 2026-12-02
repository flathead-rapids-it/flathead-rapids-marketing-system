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

import { verifyServiceToken } from '@frys/auth-middleware';
import { createCampaignsRouter } from '../src/routes/campaigns';
import { parseSchedule, atExpression } from '../src/schedule-rules';
import { awsScheduler, scheduleName, schedulerConfigFromEnv, FIRE_SOURCE, type SchedulerPort } from '../src/scheduler';
import { fireScheduledPost } from '../src/fire';
import type { PublishRequest, PublishResponse, PublisherClient, StudioClient } from '../src/clients';

const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const VARIANT = '11111111-1111-4111-8111-111111111111';
const KEY = 'k'.repeat(40);

const NOW = new Date('2026-12-01T18:00:00Z');
const inMinutes = (m: number, from = Date.now()) => new Date(from + m * 60_000).toISOString();

describe('time rules', () => {
  const targets = ['facebook', 'instagram'];
  const ok = { facebook: '2026-12-01T18:10:00Z', instagram: '2026-12-01T18:20:00-07:00' };

  it('accepts a time per channel and defaults to a dry run', () => {
    const r = parseSchedule({ times: ok }, targets, NOW);
    expect(r).toMatchObject({ ok: true, dryRun: true });
    if (r.ok) expect(r.times.instagram.toISOString()).toBe('2026-12-02T01:20:00.000Z');
  });
  it('is a real post only when dry_run is exactly false', () => {
    expect(parseSchedule({ times: ok, dry_run: false }, targets, NOW)).toMatchObject({ ok: true, dryRun: false });
    expect(parseSchedule({ times: ok, dry_run: 'no' }, targets, NOW)).toMatchObject({ ok: false });
  });
  it('needs at least 5 minutes of lead, for each channel', () => {
    expect(parseSchedule({ times: { ...ok, facebook: '2026-12-01T18:04:59Z' } }, targets, NOW)).toMatchObject({ ok: false });
    expect(parseSchedule({ times: { ...ok, facebook: '2026-12-01T18:05:00Z' } }, targets, NOW)).toMatchObject({ ok: true });
  });
  it('refuses more than a year ahead', () => {
    expect(parseSchedule({ times: { facebook: '2028-01-01T00:00:00Z', instagram: ok.instagram } }, targets, NOW)).toMatchObject({ ok: false });
  });
  it('refuses a time with no zone, junk, a missing channel or an extra channel', () => {
    expect(parseSchedule({ times: { ...ok, facebook: '2026-12-05T10:00:00' } }, targets, NOW)).toMatchObject({ ok: false });
    expect(parseSchedule({ times: { ...ok, facebook: 'soon' } }, targets, NOW)).toMatchObject({ ok: false });
    expect(parseSchedule({ times: { facebook: ok.facebook } }, targets, NOW)).toMatchObject({ ok: false });
    expect(parseSchedule({ times: ok }, ['facebook'], NOW)).toMatchObject({ ok: false });
    expect(parseSchedule({}, targets, NOW)).toMatchObject({ ok: false });
  });
  it('writes the timer expression in UTC', () => {
    expect(atExpression(new Date('2026-12-05T17:00:00.000Z'))).toBe('at(2026-12-05T17:00:00)');
  });
});

describe('Scheduler calls (AWS SDK mocked)', () => {
  const cfg = { group: 'grp', roleArn: 'arn:role', targetArn: 'arn:fn' };
  const id = '22222222-2222-4222-8222-222222222222';
  const at = new Date('2026-12-05T17:00:00Z');
  const sent: any[] = [];
  const clientWith = (fail?: (cmd: any) => Error | undefined) => ({
    send: async (cmd: any) => {
      sent.push(cmd);
      const err = fail?.(cmd);
      if (err) throw err;
      return {};
    },
  });
  beforeEach(() => (sent.length = 0));

  it('creates a one-time schedule that deletes itself and calls the Planner', async () => {
    await awsScheduler(cfg, clientWith() as any).set(id, 'facebook', at);
    expect(sent).toHaveLength(1);
    expect(sent[0].constructor.name).toBe('CreateScheduleCommand');
    expect(sent[0].input).toMatchObject({
      Name: scheduleName(id, 'facebook'),
      GroupName: 'grp',
      ScheduleExpression: 'at(2026-12-05T17:00:00)',
      ScheduleExpressionTimezone: 'UTC',
      ActionAfterCompletion: 'DELETE',
      FlexibleTimeWindow: { Mode: 'OFF' },
      Target: { Arn: 'arn:fn', RoleArn: 'arn:role', RetryPolicy: { MaximumRetryAttempts: 0 } },
    });
    expect(JSON.parse(sent[0].input.Target.Input)).toEqual({ source: FIRE_SOURCE, campaign_id: id, channel: 'facebook' });
    expect(scheduleName(id, 'instagram').length).toBeLessThanOrEqual(64);
  });
  it('updates when the schedule already exists', async () => {
    const conflict = Object.assign(new Error('exists'), { name: 'ConflictException' });
    await awsScheduler(cfg, clientWith((c) => (c.constructor.name === 'CreateScheduleCommand' ? conflict : undefined)) as any).set(id, 'facebook', at);
    expect(sent.map((c) => c.constructor.name)).toEqual(['CreateScheduleCommand', 'UpdateScheduleCommand']);
  });
  it('passes other errors up', async () => {
    const boom = Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
    await expect(awsScheduler(cfg, clientWith(() => boom) as any).set(id, 'facebook', at)).rejects.toThrow('denied');
  });
  it('deletes by name and ignores a schedule that is already gone', async () => {
    const gone = Object.assign(new Error('none'), { name: 'ResourceNotFoundException' });
    await awsScheduler(cfg, clientWith(() => gone) as any).remove(id, 'instagram');
    expect(sent[0].constructor.name).toBe('DeleteScheduleCommand');
    expect(sent[0].input).toEqual({ Name: scheduleName(id, 'instagram'), GroupName: 'grp' });
  });
  it('is off unless every setting and the service key are present', () => {
    const env = { SCHEDULE_GROUP: 'g', SCHEDULER_ROLE_ARN: 'r', PLANNER_FUNCTION_ARN: 'f', SCHEDULER_SERVICE_KEY: 'k' };
    expect(schedulerConfigFromEnv(env)).toEqual({ group: 'g', roleArn: 'r', targetArn: 'f' });
    expect(schedulerConfigFromEnv({ ...env, SCHEDULER_SERVICE_KEY: '' })).toBeUndefined();
    expect(schedulerConfigFromEnv({})).toBeUndefined();
  });
});

describe('schedule API and fire handler', () => {
  let pg: PGlite;
  let app: express.Express;
  let timers: Map<string, Date>;
  let schedulerFails: boolean;
  let publishCalls: { req: PublishRequest; auth: string }[];
  let publishImpl: (r: PublishRequest) => Promise<PublishResponse>;

  const studio: StudioClient = {
    reelViewUrl: async () => ({ ok: false, kind: 'error', message: 'not used' }),
    viewUrl: async (id) => ({ ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/asset-${id}/square.jpg`, width: 1080, height: 1080 }),
  };
  const publisher: PublisherClient = {
    publish: async (r, auth) => {
      publishCalls.push({ req: r, auth });
      return publishImpl(r);
    },
  };
  const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };
  const scheduler: SchedulerPort = {
    async set(id, channel, at) {
      if (schedulerFails) throw new Error('scheduler down');
      timers.set(`${id}:${channel}`, at);
    },
    async remove(id, channel) {
      timers.delete(`${id}:${channel}`);
    },
  };
  const published = (channel = 'facebook'): PublishResponse => ({ status: 201, body: { dry_run: false, posts: [{ channel, status: 'published' }] } });
  const deps = () => ({ db, studio, publisher, serviceKey: KEY });

  beforeEach(async () => {
    pg = new PGlite();
    for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
      await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
    }
    timers = new Map();
    schedulerFails = false;
    publishCalls = [];
    publishImpl = async (r) => (r.dry_run ? { status: 200, body: { dry_run: true, posts: [{ status: 'dry_run' }] } } : published(r.targets[0]));
    app = express();
    app.use(express.json());
    app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' }, scheduler }));
  });
  afterEach(() => pg.close());

  const call = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, roles = 'marketing_manager') => {
    const r = request(app)[method](`/campaigns${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles);
    return body ? r.send(body) : r;
  };

  async function approved(targets: string[] = ['facebook', 'instagram']): Promise<string> {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO campaigns (name, objective, status, media_type, flight_start, flight_end, goal_metric, goal_value, caption, targets, created_by)
       VALUES ('Spring', 'awareness', 'approved', 'free', '2026-12-01', '2026-12-31', 'reach', 1, 'Hello', $1, $2) RETURNING id`,
      [JSON.stringify(targets), MANAGER]
    );
    await pg.query('INSERT INTO campaign_assets (campaign_id, asset_variant_id, added_by) VALUES ($1, $2, $3)', [rows[0].id, VARIANT, MANAGER]);
    return rows[0].id;
  }
  const times = (fb = 10, ig = fb) => ({ facebook: inMinutes(fb), instagram: inMinutes(ig) });
  const row = async (id: string, channel: string) => (await pg.query<any>('SELECT * FROM campaign_schedules WHERE campaign_id = $1 AND channel = $2', [id, channel])).rows[0];
  const dueNow = (id: string) => pg.query(`UPDATE campaign_schedules SET scheduled_at = NOW() WHERE campaign_id = $1`, [id]);
  const campaignStatus = async (id: string) => (await pg.query<any>('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0].status;

  describe('schedule, change, cancel', () => {
    it('schedules both channels with one time', async () => {
      const id = await approved();
      const t = inMinutes(30);
      const res = await call('put', `/${id}/schedule`, { times: { facebook: t, instagram: t }, dry_run: false });
      expect(res.status).toBe(200);
      expect(res.body.data.map((r: any) => [r.channel, r.state, r.dry_run])).toEqual([['facebook', 'scheduled', false], ['instagram', 'scheduled', false]]);
      expect([...timers.keys()].sort()).toEqual([`${id}:facebook`, `${id}:instagram`]);
      expect(await campaignStatus(id)).toBe('approved');
    });
    it('schedules different times per channel', async () => {
      const id = await approved();
      const res = await call('put', `/${id}/schedule`, { times: times(10, 90) });
      expect(res.status).toBe(200);
      expect(timers.get(`${id}:instagram`)!.getTime() - timers.get(`${id}:facebook`)!.getTime()).toBeGreaterThan(70 * 60_000);
    });
    it('changes the time and keeps one row per channel', async () => {
      const id = await approved();
      await call('put', `/${id}/schedule`, { times: times(10) });
      const later = times(120);
      const res = await call('put', `/${id}/schedule`, { times: later });
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(timers.get(`${id}:facebook`)!.toISOString()).toBe(new Date(Math.floor(Date.parse(later.facebook) / 1000) * 1000).toISOString());
    });
    it('cancels all channels, or one', async () => {
      const id = await approved();
      await call('put', `/${id}/schedule`, { times: times() });
      const one = await call('delete', `/${id}/schedule?channel=facebook`);
      expect(one.status).toBe(200);
      expect((await row(id, 'facebook')).state).toBe('cancelled');
      expect((await row(id, 'instagram')).state).toBe('scheduled');
      expect([...timers.keys()]).toEqual([`${id}:instagram`]);
      expect((await call('delete', `/${id}/schedule`)).status).toBe(200);
      expect(timers.size).toBe(0);
      expect((await call('delete', `/${id}/schedule`)).status).toBe(404);
    });
    it('can be scheduled again after a cancel', async () => {
      const id = await approved();
      await call('put', `/${id}/schedule`, { times: times() });
      await call('delete', `/${id}/schedule`);
      expect((await call('put', `/${id}/schedule`, { times: times() })).status).toBe(200);
      expect((await row(id, 'facebook')).state).toBe('scheduled');
    });
    it('refuses a time under 5 minutes, a missing channel and a campaign that is not approved', async () => {
      const id = await approved();
      expect((await call('put', `/${id}/schedule`, { times: times(2) })).status).toBe(400);
      expect((await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(30) } })).status).toBe(400);
      await pg.query(`UPDATE campaigns SET status = 'pending_approval' WHERE id = $1`, [id]);
      expect((await call('put', `/${id}/schedule`, { times: times() })).status).toBe(409);
      expect(timers.size).toBe(0);
    });
    it('is for managers; volunteers may only read; scheduling is off without a timer service', async () => {
      const id = await approved();
      expect((await call('put', `/${id}/schedule`, { times: times() }, 'volunteer')).status).toBe(403);
      expect((await call('delete', `/${id}/schedule`, undefined, 'volunteer')).status).toBe(403);
      const off = express().use(express.json()).use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' } }));
      const res = await request(off).put(`/campaigns/${id}/schedule`).set('authorization', 'Bearer x').set('x-test-roles', 'marketing_manager').send({ times: times() });
      expect(res.status).toBe(503);
    });
    it('leaves nothing scheduled in the database when the timer service fails', async () => {
      const id = await approved();
      schedulerFails = true;
      expect((await call('put', `/${id}/schedule`, { times: times() })).status).toBe(500);
      expect(await row(id, 'facebook')).toBeUndefined();
    });
    it('blocks a real Post now while scheduled, but not a dry run', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(30) } });
      const real = await call('post', `/${id}/post-now`, { dry_run: false });
      expect(real.status).toBe(409);
      expect(real.body.code).toBe('SCHEDULED');
      expect((await call('post', `/${id}/post-now`, { dry_run: true })).status).toBe(200);
      await call('delete', `/${id}/schedule`);
      expect((await call('post', `/${id}/post-now`, { dry_run: false })).status).toBe(200);
    });
  });

  describe('fire', () => {
    const fire = (id: string, channel = 'facebook') => fireScheduledPost(deps(), { campaign_id: id, channel });

    it('posts one channel for real, with the service token and a per-channel key', async () => {
      const id = await approved();
      await call('put', `/${id}/schedule`, { times: times(), dry_run: false });
      await dueNow(id);
      expect(await fire(id, 'facebook')).toBe('posted');
      expect(publishCalls).toHaveLength(1);
      expect(publishCalls[0].req).toMatchObject({ targets: ['facebook'], dry_run: false, idempotency_key: `${id}:facebook:1` });
      const user = verifyServiceToken(publishCalls[0].auth.slice(7), [KEY]);
      expect(user).toMatchObject({ oid: MANAGER, campaignId: id, via: 'scheduler' });
      expect(publishCalls[0].auth).not.toContain(KEY); // the key itself is never sent
      expect((await row(id, 'facebook')).state).toBe('done');
      expect((await row(id, 'instagram')).state).toBe('scheduled');
      expect(await campaignStatus(id)).toBe('approved'); // Instagram is still to come
      expect(await fire(id, 'instagram')).toBe('posted');
      expect(await campaignStatus(id)).toBe('posted');
    });
    it('G1: a schedule is refused after a Post now that ended unknown', async () => {
      const id = await approved(['facebook']);
      await pg.query(`UPDATE campaigns SET publish_state = 'unknown' WHERE id = $1`, [id]);
      const res = await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('UNKNOWN_OUTCOME');
      expect(timers.size).toBe(0);
    });
    it('G1: a fire never posts when Post now is unsettled, even if the row was scheduled first', async () => {
      for (const state of ['unknown', 'in_flight']) {
        publishCalls.length = 0;
        const id = await approved(['facebook']);
        await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
        await dueNow(id);
        await pg.query(`UPDATE campaigns SET publish_state = $2 WHERE id = $1`, [id, state]);
        expect(await fire(id)).toBe('failed');
        expect(publishCalls).toHaveLength(0);
        expect((await row(id, 'facebook')).result.code).toBe('BLOCKED');
      }
    });
    it('a repeat fire posts nothing more', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fire(id)).toBe('posted');
      expect(await fire(id)).toBe('skipped:not_scheduled');
      expect(publishCalls).toHaveLength(1);
    });
    it('two fires at once post once', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      const results = await Promise.all([fire(id), fire(id)]);
      expect(results.sort()).toEqual(['posted', 'skipped:not_scheduled']);
      expect(publishCalls).toHaveLength(1);
    });
    it('does nothing for a cancelled schedule', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await call('delete', `/${id}/schedule`);
      await dueNow(id);
      expect(await fire(id)).toBe('skipped:not_scheduled');
      expect(publishCalls).toHaveLength(0);
    });
    it('does nothing when the campaign is no longer approved', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      await pg.query(`UPDATE campaigns SET status = 'rejected' WHERE id = $1`, [id]);
      expect(await fire(id)).toBe('skipped:not_approved');
      expect(publishCalls).toHaveLength(0);
      expect((await row(id, 'facebook')).state).toBe('cancelled');
    });
    it('ignores a timer that fires long before the chosen time', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(60) }, dry_run: false });
      expect(await fire(id)).toBe('skipped:too_early');
      expect(publishCalls).toHaveLength(0);
      expect((await row(id, 'facebook')).state).toBe('scheduled');
    });
    it('ignores an unknown schedule', async () => {
      expect(await fire('33333333-3333-4333-8333-333333333333')).toBe('skipped:not_scheduled');
      expect(await fireScheduledPost(deps(), {})).toBe('skipped:error'); // junk event: logged, never thrown
    });
    it('a dry-run schedule takes the dry-run path and leaves the campaign approved', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) } });
      await dueNow(id);
      expect(await fire(id)).toBe('dry_run_done');
      expect(publishCalls[0].req).toMatchObject({ dry_run: true });
      expect(publishCalls[0].req.idempotency_key).toBeUndefined();
      expect((await row(id, 'facebook')).state).toBe('done');
      expect(await campaignStatus(id)).toBe('approved');
    });
    it('a definite failure can be rescheduled with a new key', async () => {
      const id = await approved(['facebook']);
      publishImpl = async () => ({ status: 400, body: { code: 'BAD_REQUEST' } });
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fire(id)).toBe('failed');
      expect((await row(id, 'facebook')).state).toBe('failed');
      expect(await campaignStatus(id)).toBe('approved');
      publishImpl = async () => published();
      expect((await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false })).status).toBe(200);
      await dueNow(id);
      expect(await fire(id)).toBe('posted');
      expect(publishCalls[1].req.idempotency_key).toBe(`${id}:facebook:2`);
    });
    it('an unknown outcome keeps the same key for the retry', async () => {
      const id = await approved(['facebook']);
      publishImpl = async () => {
        throw new Error('timeout');
      };
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fire(id)).toBe('unknown');
      publishImpl = async () => published();
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fire(id)).toBe('posted');
      expect(publishCalls.map((c) => c.req.idempotency_key)).toEqual([`${id}:facebook:1`, `${id}:facebook:1`]);
    });
    it('puts the timer back when an old one fires early (F9)', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(60) }, dry_run: false });
      timers.clear();
      expect(await fireScheduledPost({ ...deps(), scheduler }, { campaign_id: id, channel: 'facebook' })).toBe('skipped:too_early');
      expect(timers.has(`${id}:facebook`)).toBe(true);
    });
    it('gives up cleanly, nothing posted, when the Lambda is out of time (F7)', async () => {
      const id = await approved(['facebook']);
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fireScheduledPost({ ...deps(), remainingMs: () => 1000 }, { campaign_id: id, channel: 'facebook' })).toBe('failed');
      expect(publishCalls).toHaveLength(0);
      expect((await row(id, 'facebook')).result.code).toBe('TIMEOUT');
    });
    it('a row stuck in firing becomes unknown after 5 minutes, on GET, PUT and DELETE (F7)', async () => {
      const id = await approved(['facebook']);
      for (const act of [() => call('get', `/${id}/schedule`), () => call('put', `/${id}/schedule`, { times: { facebook: inMinutes(30) } }), () => call('delete', `/${id}/schedule`)]) {
        await pg.query('DELETE FROM campaign_schedules');
        await pg.query(
          `INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, scheduled_by, fired_at) VALUES ($1, 'facebook', NOW(), 'firing', $2, NOW() - INTERVAL '6 minutes')`,
          [id, MANAGER]
        );
        await act();
        const r = await row(id, 'facebook');
        expect(r.state === 'unknown' || r.state === 'scheduled').toBe(true); // never stuck in firing
        expect(r.reuse_key).toBe(true);
      }
      await pg.query(`UPDATE campaign_schedules SET state = 'firing', fired_at = NOW()`);
      expect((await call('get', `/${id}/schedule`)).body.data[0].state).toBe('firing'); // a fresh one is left alone
    });
    it('after an unknown outcome: no real Post now, and Cancel does not hide it (F8)', async () => {
      const id = await approved(['facebook']);
      publishImpl = async () => {
        throw new Error('timeout');
      };
      await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
      await dueNow(id);
      expect(await fireScheduledPost(deps(), { campaign_id: id, channel: 'facebook' })).toBe('unknown');
      const now = await call('post', `/${id}/post-now`, { dry_run: false });
      expect(now.status).toBe(409);
      expect(now.body.code).toBe('SCHEDULED');
      const del = await call('delete', `/${id}/schedule`);
      expect(del.status).toBe(409);
      expect(del.body.code).toBe('UNKNOWN_OUTCOME');
      expect((await row(id, 'facebook')).state).toBe('unknown');
    });
    it('logs say who and via, and never print a token or the key (F6)', async () => {
      const lines: string[] = [];
      const grab = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
      const l = jest.spyOn(console, 'log').mockImplementation(grab);
      const e = jest.spyOn(console, 'error').mockImplementation(grab);
      try {
        const id = await approved(['facebook']);
        publishImpl = async () => ({ status: 502, body: { code: 'META_ERROR', message: 'bad' } });
        await call('put', `/${id}/schedule`, { times: { facebook: inMinutes(10) }, dry_run: false });
        await dueNow(id);
        await fireScheduledPost(deps(), { campaign_id: id, channel: 'facebook' });
        await call('delete', `/${id}/schedule`);
      } finally {
        l.mockRestore();
        e.mockRestore();
      }
      const all = lines.join('\n');
      expect(all).toContain('"via":"scheduler"');
      expect(all).toContain('"via":"user"');
      expect(all).not.toContain(KEY);
      expect(all).not.toContain('sched:');
      expect(all).not.toContain('Bearer');
    });
    it('will not schedule a channel that already posted for real', async () => {
      const id = await approved();
      await call('put', `/${id}/schedule`, { times: times(), dry_run: false });
      await dueNow(id);
      await fire(id, 'facebook');
      const res = await call('put', `/${id}/schedule`, { times: times(), dry_run: false });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_POSTED');
    });
  });
});
