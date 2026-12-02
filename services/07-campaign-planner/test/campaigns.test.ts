import express from 'express';
import request from 'supertest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

// Same shape as the real middleware: roles and oid come from test headers.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = {
      oid: String(req.headers['x-test-oid'] ?? '00000000-0000-4000-8000-000000000001'),
      roles: String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean),
    };
    next();
  },
}));

import { createCampaignsRouter } from '../src/routes/campaigns';
import type { PublishRequest, PublishResponse, PublisherClient, StudioClient } from '../src/clients';

const MANAGER = '00000000-0000-4000-8000-0000000000aa';
const VOLUNTEER = '00000000-0000-4000-8000-0000000000bb';
const VARIANT = '11111111-1111-4111-8111-111111111111';
const GHOST = '22222222-2222-4222-8222-222222222222';
const DENIED = '33333333-3333-4333-8333-333333333333';
const STORY = '44444444-4444-4444-8444-444444444444';
const WIDE = '55555555-5555-4555-8555-555555555555';

let pg: PGlite;
let publishCalls: PublishRequest[];
let publishImpl: (r: PublishRequest) => Promise<PublishResponse>;
let app: express.Express;

const studio: StudioClient = {
  reelViewUrl: async () => ({ ok: false, kind: 'error', message: 'not used' }),
  async viewUrl(id) {
    if (id === GHOST) return { ok: false, kind: 'not_found', message: 'Variant does not exist' };
    if (id === DENIED) return { ok: false, kind: 'forbidden', message: 'Asset Studio did not allow this user to use the image' };
    const [width, height] = id === STORY ? [1080, 1920] : id === WIDE ? [1200, 630] : [1080, 1080];
    return { ok: true, url: `https://img.example/${id}.jpg`, storage_key: `variants/asset-${id}/square.jpg`, width, height };
  },
};
const publisher: PublisherClient = {
  publish: async (r, auth) => {
    publishCalls.push({ ...r, ...({ auth } as object) });
    return publishImpl(r);
  },
};
const published = (id = 'fb1'): PublishResponse => ({
  status: 201,
  body: { dry_run: false, posts: [{ channel: 'facebook', channel_post_id: id, status: 'published' }] },
});

const db = {
  query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<{ rows: any[] }>,
};

afterEach(() => pg.close());

beforeEach(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  publishCalls = [];
  publishImpl = async () => published();
  app = express();
  app.use(express.json());
  app.use('/campaigns', createCampaignsRouter({ db: db as any, studio, publisher, authConfig: { tenantId: 't', clientId: 'c' } }));
});

type Who = 'manager' | 'admin' | 'volunteer' | 'guest';
const as = (who: Who) => {
  const roles = { manager: 'marketing_manager', admin: 'admin', volunteer: 'volunteer', guest: '' }[who];
  const oid = who === 'volunteer' ? VOLUNTEER : MANAGER;
  return (r: request.Test) => r.set('authorization', 'Bearer jwt-1').set('x-test-roles', roles).set('x-test-oid', oid);
};
const call = (who: Who, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) => {
  const r = as(who)(request(app)[method](`/campaigns${path}`));
  return body ? r.send(body) : r;
};

const input = { name: 'Spring', objective: 'rec_registration', media_type: 'free', flight_start: '2026-03-01', flight_end: '2026-03-31', goal_metric: 'signups', goal_value: 50, caption: 'Sign up!', targets: ['facebook'] };

async function draft(who: Who = 'manager', extra: object = {}): Promise<string> {
  const res = await call(who, 'post', '', { ...input, ...extra });
  expect(res.status).toBe(201);
  return res.body.id;
}
async function withAsset(who: Who = 'manager'): Promise<string> {
  const id = await draft(who);
  expect((await call(who, 'post', `/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(201);
  return id;
}
async function pending(): Promise<string> {
  const id = await withAsset();
  expect((await call('manager', 'post', `/${id}/submit`)).status).toBe(200);
  return id;
}
async function approved(): Promise<string> {
  const id = await pending();
  expect((await call('manager', 'post', `/${id}/approve`)).status).toBe(200);
  return id;
}
const statusOf = async (id: string) => (await pg.query<{ status: string }>('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0].status;

describe('create, read, update, delete', () => {
  it('creates a draft owned by the caller and lists it', async () => {
    const id = await draft();
    const got = await call('manager', 'get', `/${id}`);
    expect(got.body).toMatchObject({ status: 'draft', created_by: MANAGER, flight_start: '2026-03-01', goal_value: 50, targets: ['facebook'] });
    const list = await call('manager', 'get', '?status=draft');
    expect(list.body.total).toBe(1);
  });

  it('rejects bad input', async () => {
    expect((await call('manager', 'post', '', { ...input, objective: 'nope' })).status).toBe(400);
    expect((await call('manager', 'post', '', { ...input, targets: ['tiktok'] })).status).toBe(400);
    expect((await call('manager', 'post', '', { ...input, flight_end: '2026-02-01' })).status).toBe(400);
    expect((await call('manager', 'get', '/not-a-uuid')).status).toBe(404);
  });

  it('patches and deletes a draft only', async () => {
    const id = await draft();
    expect((await call('manager', 'patch', `/${id}`, { name: 'New' })).body.name).toBe('New');
    expect((await call('manager', 'patch', `/${id}`, { flight_end: '2026-01-01' })).status).toBe(400);
    await call('manager', 'post', `/${id}/assets`, { asset_variant_id: VARIANT });
    await call('manager', 'post', `/${id}/submit`);
    expect((await call('manager', 'patch', `/${id}`, { name: 'Late' })).status).toBe(409);
    expect((await call('manager', 'delete', `/${id}`)).status).toBe(409);
    const other = await draft();
    expect((await call('manager', 'delete', `/${other}`)).status).toBe(204);
    expect((await call('manager', 'get', `/${other}`)).status).toBe(404);
  });
});

describe('assets', () => {
  it('adds, lists and removes a variant on a draft', async () => {
    const id = await draft();
    await call('manager', 'post', `/${id}/assets`, { asset_variant_id: VARIANT, caption: 'x', channels: ['facebook'] });
    expect((await call('manager', 'get', `/${id}/assets`)).body.data).toHaveLength(1);
    expect((await call('manager', 'delete', `/${id}/assets/${VARIANT}`)).status).toBe(204);
    expect((await call('manager', 'delete', `/${id}/assets/${VARIANT}`)).status).toBe(404);
  });

  it('refuses a variant that does not exist in Asset Studio', async () => {
    const id = await draft();
    expect((await call('manager', 'post', `/${id}/assets`, { asset_variant_id: GHOST })).status).toBe(400);
    expect((await call('manager', 'get', `/${id}/assets`)).body.data).toHaveLength(0);
  });

  it('refuses changes once the campaign is not a draft', async () => {
    const id = await pending();
    expect((await call('manager', 'post', `/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(409);
    expect((await call('manager', 'delete', `/${id}/assets/${VARIANT}`)).status).toBe(409);
  });
});

describe('state machine', () => {
  const moves = ['submit', 'approve', 'reject', 'post-now'] as const;
  const body = (m: string) => (m === 'reject' ? { reason: 'no' } : m === 'post-now' ? { dry_run: false } : undefined);
  const setup: Record<string, () => Promise<string>> = {
    draft: withAsset,
    pending_approval: pending,
    approved,
    rejected: async () => {
      const id = await pending();
      await call('manager', 'post', `/${id}/reject`, { reason: 'no' });
      return id;
    },
    posted: async () => {
      const id = await approved();
      expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(200);
      return id;
    },
  };
  const legal: Record<string, string> = { draft: 'submit', pending_approval: 'approve|reject', approved: 'post-now' };

  describe.each(Object.keys(setup))('from %s', (from) => {
    it.each(moves)('%s', async (move) => {
      const id = await setup[from]();
      const res = await call('manager', 'post', `/${id}/${move}`, body(move));
      const ok = (legal[from] ?? '').split('|').includes(move);
      expect(res.status).toBe(ok ? 200 : 409);
      if (!ok) expect(await statusOf(id)).toBe(from);
    });
  });

  it('ends in the right states', async () => {
    const a = await pending();
    await call('manager', 'post', `/${a}/reject`, { reason: 'blurry' });
    const got = (await call('manager', 'get', `/${a}`)).body;
    expect(got).toMatchObject({ status: 'rejected', rejected_reason: 'blurry' });
  });

  it('needs a reason to reject', async () => {
    const id = await pending();
    expect((await call('manager', 'post', `/${id}/reject`, {})).status).toBe(400);
    expect((await call('manager', 'post', `/${id}/reject`, { reason: '  ' })).status).toBe(400);
  });

  it('will not submit an incomplete draft', async () => {
    const id = await draft();
    expect((await call('manager', 'post', `/${id}/submit`)).status).toBe(409);
  });

  it('writes an audit row for each step', async () => {
    const id = await approved();
    const rows = (await pg.query<{ action: string }>('SELECT action, actor FROM campaign_approvals WHERE campaign_id = $1 ORDER BY created_at', [id])).rows;
    expect(rows.map((r) => r.action)).toEqual(['submitted', 'approved']);
  });
});

describe('roles', () => {
  it.each([['volunteer', 403], ['guest', 403], ['manager', 200], ['admin', 200]] as const)('%s approving gets %s', async (who, status) => {
    const id = await pending();
    expect((await call(who, 'post', `/${id}/approve`)).status).toBe(status);
  });

  it.each([['volunteer', 403], ['guest', 403], ['manager', 200], ['admin', 200]] as const)('%s rejecting gets %s', async (who, status) => {
    const id = await pending();
    expect((await call(who, 'post', `/${id}/reject`, { reason: 'r' })).status).toBe(status);
  });

  it.each(['volunteer', 'guest'] as const)('%s cannot post now', async (who) => {
    const id = await approved();
    expect((await call(who, 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(403);
    expect(publishCalls).toHaveLength(0);
  });

  it('needs a token', async () => {
    expect((await request(app).get('/campaigns')).status).toBe(401);
  });

  it('gives a volunteer read access only, and a clear 403 on every write', async () => {
    const id = await draft('manager');
    expect((await call('volunteer', 'get', `/${id}`)).status).toBe(404); // not their own
    expect((await call('volunteer', 'get', '')).body.total).toBe(0);
    expect((await call('volunteer', 'post', '', input)).status).toBe(403);
    expect((await call('volunteer', 'patch', `/${id}`, { name: 'x' })).status).toBe(403);
    expect((await call('volunteer', 'delete', `/${id}`)).status).toBe(403);
    expect((await call('volunteer', 'post', `/${id}/assets`, { asset_variant_id: VARIANT })).status).toBe(403);
    expect((await call('volunteer', 'delete', `/${id}/assets/${VARIANT}`)).status).toBe(403);
    expect((await call('volunteer', 'post', `/${id}/submit`)).status).toBe(403);
    expect((await call('guest', 'get', '')).status).toBe(403);
  });

  it('maps an Asset Studio 403 to 403, not 502', async () => {
    const id = await draft();
    const res = await call('manager', 'post', `/${id}/assets`, { asset_variant_id: DENIED });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('refuses at attach time an image Instagram cannot take (422), but allows it for Facebook', async () => {
    const ig = await draft('manager', { targets: ['facebook', 'instagram'] });
    const res = await call('manager', 'post', `/${ig}/assets`, { asset_variant_id: STORY });
    expect(res.status).toBe(422);
    expect(res.body.message).toContain('4:5');
    expect((await call('manager', 'post', `/${ig}/assets`, { asset_variant_id: WIDE })).status).toBe(201); // 1.90
    // Per-asset channels override the campaign targets.
    expect((await call('manager', 'post', `/${ig}/assets`, { asset_variant_id: STORY, channels: ['facebook'] })).status).toBe(201);
    expect((await call('manager', 'post', `/${ig}/assets`, { asset_variant_id: STORY, channels: ['instagram'] })).status).toBe(422);
    const fb = await draft('manager', { targets: ['facebook'] });
    expect((await call('manager', 'post', `/${fb}/assets`, { asset_variant_id: STORY })).status).toBe(201);
  });

  it('records approved_by from the token, never the body', async () => {
    const id = await pending();
    const res = await call('manager', 'post', `/${id}/approve`, { approved_by: VOLUNTEER });
    expect(res.body.approved_by).toBe(MANAGER);
  });

  it('lets the creator approve their own campaign', async () => {
    const id = await withAsset('manager');
    await call('manager', 'post', `/${id}/submit`);
    const res = await call('manager', 'post', `/${id}/approve`);
    expect(res.body).toMatchObject({ status: 'approved', created_by: MANAGER, approved_by: MANAGER });
  });
});

describe('post now', () => {
  it('defaults to a dry run and leaves the campaign approved', async () => {
    const id = await approved();
    publishImpl = async () => ({ status: 200, body: { dry_run: true, posts: [], planned_requests: [{}] } });
    const res = await call('manager', 'post', `/${id}/post-now`);
    expect(res.status).toBe(200);
    expect(publishCalls[0]).toMatchObject({ dry_run: true });
    expect(await statusOf(id)).toBe('approved');
  });

  it.each([[{ dry_run: true }], [{}], [{ dry_run: null }]])('treats %j as a dry run or an error, never a real post', async (b) => {
    const id = await approved();
    publishImpl = async () => ({ status: 200, body: { dry_run: true, posts: [] } });
    await call('manager', 'post', `/${id}/post-now`, b);
    expect(publishCalls.every((c) => c.dry_run === true)).toBe(true);
    expect(await statusOf(id)).toBe('approved');
  });

  it('refuses a dry run on a campaign that is not approved', async () => {
    const id = await pending();
    expect((await call('manager', 'post', `/${id}/post-now`)).status).toBe(409);
    expect(publishCalls).toHaveLength(0);
  });

  it('sends the full payload and forwards the caller token', async () => {
    const id = await approved();
    const res = await call('manager', 'post', `/${id}/post-now`, { dry_run: false });
    expect(res.status).toBe(200);
    expect(publishCalls[0]).toMatchObject({
      campaign_id: id,
      caption: 'Sign up!',
      targets: ['facebook'],
      dry_run: false,
      idempotency_key: `${id}:1`,
      variants: [{ variant_id: VARIANT, image_url: `https://img.example/${VARIANT}.jpg`, storage_key: `variants/asset-${VARIANT}/square.jpg` }],
      auth: 'Bearer jwt-1',
    });
    expect(res.body.campaign).toMatchObject({ status: 'posted' });
    expect(res.body.campaign.publish_result.posts[0].channel_post_id).toBe('fb1');
    expect(res.body.campaign.posted_at).toBeTruthy();
  });

  it('a second post-now does not post again', async () => {
    const id = await approved();
    await call('manager', 'post', `/${id}/post-now`, { dry_run: false });
    const again = await call('manager', 'post', `/${id}/post-now`, { dry_run: false });
    expect(again.status).toBe(409);
    expect(publishCalls.filter((c) => !c.dry_run)).toHaveLength(1);
  });

  it('two calls at once post once', async () => {
    const id = await approved();
    publishImpl = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return published();
    };
    const [a, b] = await Promise.all([
      call('manager', 'post', `/${id}/post-now`, { dry_run: false }),
      call('manager', 'post', `/${id}/post-now`, { dry_run: false }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(publishCalls).toHaveLength(1);
  });

  it('a definite failure leaves the campaign approved, and the retry uses a new key', async () => {
    const id = await approved();
    publishImpl = async () => ({ status: 201, body: { dry_run: false, posts: [{ channel: 'facebook', status: 'failed', error: 'bad' }] } });
    const res = await call('manager', 'post', `/${id}/post-now`, { dry_run: false });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('PUBLISH_FAILED');
    expect(await statusOf(id)).toBe('approved');
    publishImpl = async () => published();
    expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(200);
    expect(publishCalls.map((c) => c.idempotency_key)).toEqual([`${id}:1`, `${id}:2`]);
  });

  it('an unanswered call leaves the campaign approved, and the retry reuses the key', async () => {
    const id = await approved();
    publishImpl = async () => {
      throw new Error('timeout');
    };
    const res = await call('manager', 'post', `/${id}/post-now`, { dry_run: false });
    expect(res.status).toBe(504);
    expect(await statusOf(id)).toBe('approved');
    publishImpl = async () => published();
    expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(200);
    expect(publishCalls.map((c) => c.idempotency_key)).toEqual([`${id}:1`, `${id}:1`]);
    expect(await statusOf(id)).toBe('posted');
  });

  it('a Publisher error status leaves the campaign approved', async () => {
    const id = await approved();
    publishImpl = async () => ({ status: 403, body: { code: 'FORBIDDEN' } });
    expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(502);
    expect(await statusOf(id)).toBe('approved');
  });

  it('a dry-run answer to a real request is never counted as posted', async () => {
    const id = await approved();
    publishImpl = async () => ({ status: 200, body: { dry_run: true, posts: [{ status: 'dry_run' }] } });
    expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(502);
    expect(await statusOf(id)).toBe('approved');
  });

  it('does not call the Publisher when a variant cannot be resolved', async () => {
    const id = await approved();
    await pg.query('INSERT INTO campaign_assets (campaign_id, asset_variant_id, added_by) VALUES ($1, $2, $3)', [id, GHOST, MANAGER]);
    expect((await call('manager', 'post', `/${id}/post-now`, { dry_run: false })).status).toBe(409);
    expect(publishCalls).toHaveLength(0);
  });
});
