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
import type { SchedulerPort } from '../src/scheduler';
import type { PublisherClient, StudioClient } from '../src/clients';

const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000bb';
const SQUARE = '11111111-1111-4111-8111-111111111111';
const STORY = '33333333-3333-4333-8333-333333333333';

describe('campaign lifecycle API', () => {
  let pg: PGlite;
  let app: express.Express;
  let timers: Set<string>;
  let removeFails = false;

  const studio: StudioClient = {
    reelViewUrl: async () => ({ ok: false, kind: 'error', message: 'not used' }),
    async viewUrl(id) {
      const [width, height] = id === STORY ? [1080, 1920] : [1080, 1080];
      return { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/asset-${id}/square.jpg`, width, height };
    },
  };
  const publisher: PublisherClient = { publish: async () => ({ status: 200, body: { dry_run: true, posts: [] } }) };
  const scheduler: SchedulerPort = {
    async set(id, ch) { timers.add(`${id}:${ch}`); },
    async remove(id, ch) {
      if (removeFails) throw new Error('scheduler down');
      timers.delete(`${id}:${ch}`);
    },
  };
  const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };

  beforeEach(async () => {
    pg = new PGlite();
    const dir = join(__dirname, '../src/db/migrations');
    for (const f of readdirSync(dir).sort()) {
      await pg.exec(readFileSync(join(dir, f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
    }
    timers = new Set();
    removeFails = false;
    app = express();
    app.use(express.json());
    app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' }, scheduler }));
  });
  afterEach(() => pg.close());

  const call = (method: 'get' | 'post' | 'patch', path: string, body?: object, roles = 'marketing_manager', oid = MANAGER) => {
    const r = request(app)[method](`/campaigns${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles).set('x-test-oid', oid);
    return body ? r.send(body) : r;
  };
  async function make(status: string, extra: Record<string, unknown> = {}, variant = SQUARE): Promise<string> {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO campaigns (name, objective, status, media_type, flight_start, flight_end, goal_metric, goal_value, caption, targets, created_by, approved_by, rejected_reason, publish_state)
       VALUES ('Spring', 'awareness', $1, 'free', '2026-12-01', '2026-12-31', 'reach', 1, 'Hello', $2, $3, $4, $5, $6) RETURNING id`,
      [status, JSON.stringify(extra.targets ?? ['facebook']), MANAGER, status === 'approved' ? OTHER : null, extra.reason ?? null, extra.publish_state ?? null]
    );
    await pg.query('INSERT INTO campaign_assets (campaign_id, asset_variant_id, added_by) VALUES ($1, $2, $3)', [rows[0].id, variant, MANAGER]);
    return rows[0].id;
  }
  const sched = (id: string, channel: string, state: string) =>
    pg.query(
      `INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, scheduled_by, fired_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', $3, $4, NOW())`,
      [id, channel, state, MANAGER]
    ).then(() => { if (state === 'scheduled') timers.add(`${id}:${channel}`); });
  const status = async (id: string) => (await pg.query<any>('SELECT status, approved_by, rejected_reason FROM campaigns WHERE id = $1', [id])).rows[0];
  const schedState = async (id: string, ch: string) => (await pg.query<any>('SELECT state FROM campaign_schedules WHERE campaign_id = $1 AND channel = $2', [id, ch])).rows[0]?.state;

  describe('revise', () => {
    it('sends a rejected campaign back to draft and keeps the reason', async () => {
      const id = await make('rejected', { reason: 'Wrong date' });
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'draft', rejected_reason: 'Wrong date' });
      expect((await call('patch', `/${id}`, { caption: 'Fixed' })).status).toBe(200);
      const h = await call('get', `/${id}/history`);
      expect(h.body.data.map((r: any) => [r.action, r.reason])).toEqual([['revised', 'from rejected']]);
    });

    it('sends an approved campaign back to draft, clears approved_by, cancels schedules and timers', async () => {
      const id = await make('approved', { targets: ['facebook', 'instagram'] });
      await sched(id, 'facebook', 'scheduled');
      await sched(id, 'instagram', 'failed');
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('draft');
      expect((await status(id)).approved_by).toBeNull();
      expect(await schedState(id, 'facebook')).toBe('cancelled');
      expect(await schedState(id, 'instagram')).toBe('cancelled');
      expect(timers.size).toBe(0);
    });

    it.each(['draft', 'pending_approval', 'posted'])('refuses a %s campaign', async (s) => {
      const id = await make(s);
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(409);
      expect((await status(id)).status).toBe(s);
    });

    it.each(['firing', 'unknown'])('refuses an approved campaign with a %s schedule and cancels nothing', async (state) => {
      const id = await make('approved', { targets: ['facebook', 'instagram'] });
      await sched(id, 'facebook', 'scheduled');
      await sched(id, 'instagram', state);
      if (state === 'firing') await pg.query(`UPDATE campaign_schedules SET fired_at = NOW() WHERE campaign_id = $1`, [id]);
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(409);
      expect((await status(id)).status).toBe('approved');
      expect(await schedState(id, 'facebook')).toBe('scheduled');
      expect(timers.has(`${id}:facebook`)).toBe(true);
    });

    it('treats a firing row older than 5 minutes as unknown and refuses', async () => {
      const id = await make('approved');
      await sched(id, 'facebook', 'firing');
      await pg.query(`UPDATE campaign_schedules SET fired_at = NOW() - INTERVAL '10 minutes' WHERE campaign_id = $1`, [id]);
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('UNKNOWN_OUTCOME');
    });

    it.each(['in_flight', 'unknown'])('refuses when publish_state is %s', async (publish_state) => {
      const id = await make('approved', { publish_state });
      expect((await call('post', `/${id}/revise`)).status).toBe(409);
      expect((await status(id)).status).toBe('approved');
    });

    it('allows a revise after a failed Post now', async () => {
      const id = await make('approved', { publish_state: 'failed' });
      expect((await call('post', `/${id}/revise`)).status).toBe(200);
    });

    it('two revises at once: one wins, one is refused', async () => {
      const id = await make('approved');
      await sched(id, 'facebook', 'scheduled');
      const [a, b] = await Promise.all([call('post', `/${id}/revise`), call('post', `/${id}/revise`)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect((await pg.query(`SELECT 1 FROM campaign_events WHERE campaign_id = $1`, [id])).rows).toHaveLength(1);
    });

    it('the guarded update refuses when a post turns unknown after the read', async () => {
      const id = await make('approved');
      // Flip publish_state exactly when the schedule lookup runs, after the route read the campaign.
      const orig = db.query;
      db.query = (text: string, params?: unknown[]) => {
        if (text.includes("state IN ('firing', 'unknown')") && text.startsWith('SELECT')) {
          db.query = orig;
          return pg.query(`UPDATE campaigns SET publish_state = 'unknown' WHERE id = $1`, [id]).then(() => orig(text, params));
        }
        return orig(text, params);
      };
      const res = await call('post', `/${id}/revise`);
      db.query = orig;
      expect(res.status).toBe(409);
      expect((await status(id)).status).toBe('approved');
    });

    it('F1: refuses when a channel was posted for real, and cancels nothing', async () => {
      const id = await make('approved', { targets: ['facebook', 'instagram'] });
      await sched(id, 'facebook', 'done');
      await sched(id, 'instagram', 'scheduled');
      const res = await call('post', `/${id}/revise`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_POSTED');
      expect((await status(id)).status).toBe('approved');
      expect(await schedState(id, 'instagram')).toBe('scheduled');
      expect(timers.has(`${id}:instagram`)).toBe(true);
    });

    it('F1: a dry-run done row does not block a revise', async () => {
      const id = await make('approved');
      await sched(id, 'facebook', 'done');
      await pg.query(`UPDATE campaign_schedules SET dry_run = TRUE WHERE campaign_id = $1`, [id]);
      expect((await call('post', `/${id}/revise`)).status).toBe(200);
    });

    it('F1: the guarded update refuses when a real post lands after the read', async () => {
      const id = await make('approved');
      const orig = db.query;
      db.query = (text: string, params?: unknown[]) => {
        if (text.startsWith('UPDATE campaigns SET status')) {
          db.query = orig;
          return pg.query(`INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, scheduled_by, dry_run) VALUES ($1, 'facebook', NOW(), 'done', $2, FALSE)`, [id, MANAGER]).then(() => orig(text, params));
        }
        return orig(text, params);
      };
      const res = await call('post', `/${id}/revise`);
      db.query = orig;
      expect(res.status).toBe(409);
      expect((await status(id)).status).toBe('approved');
    });

    it('F2: a schedule set during the revise stops it and the campaign stays approved', async () => {
      const id = await make('approved');
      const orig = db.query;
      db.query = (text: string, params?: unknown[]) => {
        if (text.startsWith('UPDATE campaigns SET status')) {
          db.query = orig;
          return pg.query(`INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, scheduled_by) VALUES ($1, 'facebook', NOW() + INTERVAL '1 hour', 'scheduled', $2)`, [id, MANAGER]).then(() => orig(text, params));
        }
        return orig(text, params);
      };
      const res = await call('post', `/${id}/revise`);
      db.query = orig;
      expect(res.status).toBe(409);
      expect((await status(id)).status).toBe('approved');
      // A second try cancels it cleanly.
      expect((await call('post', `/${id}/revise`)).status).toBe(200);
      expect(await schedState(id, 'facebook')).toBe('cancelled');
    });

    it('F2: approve cancels a stray scheduled row and its timer', async () => {
      const id = await make('pending_approval');
      await sched(id, 'facebook', 'scheduled');
      expect((await call('post', `/${id}/approve`)).status).toBe(200);
      expect(await schedState(id, 'facebook')).toBe('cancelled');
      expect(timers.size).toBe(0);
    });

    it('F3: a stuck in_flight says to press Post now first', async () => {
      const id = await make('approved', { publish_state: 'in_flight' });
      const res = await call('post', `/${id}/revise`);
      expect(res.body.code).toBe('IN_PROGRESS');
      expect(res.body.message).toMatch(/Post now/);
    });

    it('needs a manager and an existing campaign', async () => {
      const id = await make('rejected');
      expect((await call('post', `/${id}/revise`, undefined, 'volunteer')).status).toBe(403);
      expect((await call('post', `/22222222-2222-4222-8222-222222222222/revise`)).status).toBe(404);
      expect((await call('post', `/nope/revise`)).status).toBe(404);
    });
  });

  describe('withdraw', () => {
    it('moves pending back to draft and records it', async () => {
      const id = await make('pending_approval');
      const res = await call('post', `/${id}/withdraw`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('draft');
      expect((await call('get', `/${id}/history`)).body.data.map((r: any) => r.action)).toEqual(['withdrawn']);
    });
    it.each(['draft', 'approved', 'rejected', 'posted'])('refuses a %s campaign', async (s) => {
      expect((await call('post', `/${await make(s)}/withdraw`)).status).toBe(409);
    });
    it('needs a manager', async () => {
      expect((await call('post', `/${await make('pending_approval')}/withdraw`, undefined, 'volunteer')).status).toBe(403);
    });
    it('withdraw and approve at once: exactly one wins', async () => {
      const id = await make('pending_approval');
      const [w, a] = await Promise.all([call('post', `/${id}/withdraw`), call('post', `/${id}/approve`)]);
      expect([w.status, a.status].sort()).toEqual([200, 409]);
      expect((await status(id)).status).toBe(w.status === 200 ? 'draft' : 'approved');
    });
  });

  describe('history', () => {
    it('lists both tables oldest first', async () => {
      const id = await make('draft');
      expect((await call('post', `/${id}/submit`)).status).toBe(200);
      expect((await call('post', `/${id}/withdraw`)).status).toBe(200);
      expect((await call('post', `/${id}/submit`)).status).toBe(200);
      expect((await call('post', `/${id}/reject`, { reason: 'No' })).status).toBe(200);
      expect((await call('post', `/${id}/revise`)).status).toBe(200);
      const res = await call('get', `/${id}/history`);
      expect(res.status).toBe(200);
      expect(res.body.data.map((r: any) => r.action)).toEqual(['submitted', 'withdrawn', 'submitted', 'rejected', 'revised']);
      expect(res.body.data[3]).toMatchObject({ actor: MANAGER, reason: 'No' });
    });
    it('is readable by a volunteer for their own campaign only', async () => {
      const id = await make('draft');
      expect((await call('get', `/${id}/history`, undefined, 'volunteer', OTHER)).status).toBe(404);
      expect((await call('get', `/${id}/history`, undefined, 'volunteer', MANAGER)).status).toBe(200);
      expect((await call('get', `/${id}/history`, undefined, '')).status).toBe(403);
    });
  });

  describe('PATCH targets re-checks the Instagram ratio', () => {
    it('refuses Instagram when an attached image is 9:16', async () => {
      const id = await make('draft', {}, STORY);
      const res = await call('patch', `/${id}`, { targets: ['facebook', 'instagram'] });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INSTAGRAM_RATIO');
      expect(res.body.message).toMatch(/1080x1920/);
      expect((await pg.query<any>('SELECT targets FROM campaigns WHERE id = $1', [id])).rows[0].targets).toEqual(['facebook']);
    });
    it('allows Instagram for a square image, and any change that is not Instagram', async () => {
      const id = await make('draft');
      expect((await call('patch', `/${id}`, { targets: ['instagram'] })).status).toBe(200);
      const story = await make('draft', {}, STORY);
      expect((await call('patch', `/${story}`, { targets: ['facebook'], caption: 'x' })).status).toBe(200);
      expect((await call('patch', `/${story}`, { caption: 'y' })).status).toBe(200);
    });
    it('skips an image that is set for Facebook only', async () => {
      const id = await make('draft', {}, STORY);
      await pg.query(`UPDATE campaign_assets SET channels = '["facebook"]'::jsonb WHERE campaign_id = $1`, [id]);
      expect((await call('patch', `/${id}`, { targets: ['facebook', 'instagram'] })).status).toBe(200);
    });
  });
});
