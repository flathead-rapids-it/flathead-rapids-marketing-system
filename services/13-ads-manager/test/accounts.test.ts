// POST /accounts and PATCH /accounts/:id (add-account slice). Real migrations on PGlite, fake adapter. No network, no secret, nothing applied.
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in' });
    const roles = String(req.headers['x-roles'] ?? 'marketing_manager').split(',').filter(Boolean);
    req.user = { oid: String(req.headers['x-oid']), name: '', email: '', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { createApp } from '../src/app';
import { buildRegistry } from '../src/adapters/index';
import { runAccountWrite } from '../src/kill/run';
import { FakeAdsAdapter } from '@frys/ads-core';
import { ACCOUNT_ID, APPROVER, LIVE_USER, futurePlan, openDb, resetDb, seedAccount, seedPlan } from './executor/harness';

const ORIGIN = 'https://marketing.flatheadrapids.com';
const NAMES = { meta: 'frys-staging/ads/meta', google: 'frys-staging/ads/google', x: 'frys-staging/ads/x', 'x-sandbox': 'frys-staging/ads/x-sandbox' };
const as = (oid: string, roles: string) => ({ Authorization: 'Bearer tok', 'x-oid': oid, 'x-roles': roles });
const admin = as(LIVE_USER, 'admin');
const manager = as(APPROVER, 'marketing_manager');
const adapters = buildRegistry([{ name: 'fake', mod: { createAdapter: () => new FakeAdsAdapter() } }]);

let h: Awaited<ReturnType<typeof openDb>>;
let app: ReturnType<typeof createApp>;
const body = (o: Record<string, unknown> = {}) => ({ platform: 'meta_ads', platform_account_id: 'act_1234567890', display_name: 'Meta main', credential_ref: NAMES.meta, ...o });
const count = async () => Number((await h.pg.query<any>('SELECT COUNT(*)::int AS n FROM ad_accounts')).rows[0].n);
const flags = async () => JSON.stringify((await h.pg.query<any>('SELECT key, value FROM ad_flags ORDER BY key')).rows);

beforeAll(async () => { h = await openDb(); });
beforeEach(async () => {
  await resetDb(h.pg);
  app = createApp({ adapters, db: h.db, secretNames: NAMES });
});

describe('POST /accounts', () => {
  it('adds a sandbox account as needs_auth, with an audit row, and touches no flag', async () => {
    const before = await flags();
    const res = await request(app).post('/accounts').set(admin).send(body());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ platform: 'meta_ads', platform_account_id: 'act_1234567890', env: 'sandbox', status: 'needs_auth', credential: 'stored', daily_cap_cents: null, monthly_cap_cents: null });
    const row = (await h.pg.query<any>('SELECT * FROM ad_accounts WHERE id = $1', [res.body.data.id])).rows[0];
    expect(row).toMatchObject({ credential_ref: NAMES.meta, currency: 'USD', timezone: 'UTC', created_by: LIVE_USER });
    const audit = (await h.pg.query<any>("SELECT actor, detail FROM ad_audit WHERE action = 'account_create'")).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor: LIVE_USER });
    expect(audit[0].detail).toMatchObject({ account_id: res.body.data.id, credential_ref: NAMES.meta, env: 'sandbox' });
    expect(await flags()).toBe(before);
    expect((await request(app).get('/accounts').set(manager)).body.data.map((a: any) => a.id)).toEqual([res.body.data.id]);
  });

  it('refuses a manager (403) and no sign-in (401), and adds nothing', async () => {
    expect((await request(app).post('/accounts').set(manager).send(body())).status).toBe(403);
    expect((await request(app).post('/accounts').send(body())).status).toBe(401);
    expect((await request(app).patch(`/accounts/${ACCOUNT_ID}`).set(manager).send({ display_name: 'x' })).status).toBe(403);
    expect(await count()).toBe(0);
  });

  it('answers the preflight before sign-in with CORS headers', async () => {
    for (const [p, m] of [['/accounts', 'POST'], [`/accounts/${ACCOUNT_ID}`, 'PATCH']]) {
      const res = await request(app).options(p).set('Origin', ORIGIN).set('Access-Control-Request-Method', m).set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(res.headers['access-control-allow-methods']).toContain(m);
    }
  });

  it('refuses a credential_ref that is not one of this platform\'s ads secrets, and a wrong lane', async () => {
    const refused = async (o: Record<string, unknown>) => { const r = await request(app).post('/accounts').set(admin).send(body(o)); expect(r.status).toBe(400); return r.body.message as string; };
    await refused({ credential_ref: 'frys-staging/channels/meta-system-user-token' }); // an organic secret
    await refused({ credential_ref: NAMES.google }); // another platform's ads secret
    await refused({ credential_ref: 'arn:aws:secretsmanager:us-east-2:1:secret:x' });
    await refused({ credential_ref: 5 });
    expect(await refused({ platform: 'x_ads', platform_account_id: 'x_acc_1', env: 'sandbox', credential_ref: NAMES.x })).toMatch(/lane/i); // sandbox on the production secret
    expect(await refused({ platform: 'x_ads', platform_account_id: 'x_acc_2', env: 'production', credential_ref: NAMES['x-sandbox'], daily_cap_cents: 100, monthly_cap_cents: 1000 })).toMatch(/lane/i); // production on the sandbox secret
    expect(await count()).toBe(0);
    const ok = await request(app).post('/accounts').set(admin).send(body({ platform: 'x_ads', platform_account_id: 'x_acc_3', credential_ref: NAMES['x-sandbox'] }));
    expect(ok.status).toBe(201);
  });

  it('a production account needs caps above 0 and a credential', async () => {
    const prod = (o: Record<string, unknown>) => request(app).post('/accounts').set(admin).send(body({ env: 'production', ...o }));
    expect((await prod({})).status).toBe(400);
    expect((await prod({ daily_cap_cents: 0, monthly_cap_cents: 1000 })).status).toBe(400);
    expect((await prod({ daily_cap_cents: 100 })).status).toBe(400);
    expect((await prod({ daily_cap_cents: 5000, monthly_cap_cents: 1000 })).status).toBe(400);
    expect((await prod({ daily_cap_cents: 100, monthly_cap_cents: 1000, credential_ref: null })).status).toBe(400);
    expect(await count()).toBe(0);
    const ok = await prod({ daily_cap_cents: 100, monthly_cap_cents: 1000 });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ env: 'production', status: 'needs_auth', daily_cap_cents: 100, monthly_cap_cents: 1000 });
  });

  it('refuses bad input: unknown field, status, bad id, caps, currency, timezone, duplicate', async () => {
    const bads: Array<Record<string, unknown>> = [
      { status: 'active' }, { id: 'x' }, { platform: 'myspace' }, { platform_account_id: 'a b' }, { platform_account_id: '' }, { env: 'live' },
      { currency: 'usd' }, { timezone: 'Mars/Base' }, { daily_cap_cents: -1 }, { daily_cap_cents: 1.5 }, { monthly_cap_cents: '5' }, { display_name: 'x'.repeat(81) },
    ];
    for (const b of bads) expect((await request(app).post('/accounts').set(admin).send(body(b))).status).toBe(400);
    expect((await request(app).post('/accounts').set(admin).send([])).status).toBe(400);
    expect(await count()).toBe(0);
    expect((await request(app).post('/accounts').set(admin).send(body({ timezone: 'America/Denver', currency: 'EUR' }))).status).toBe(201);
    const dup = await request(app).post('/accounts').set(admin).send(body());
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE');
    expect(await count()).toBe(1);
  });

  it('answers 503 with no database', async () => {
    expect((await request(createApp({ adapters })).post('/accounts').set(admin).send(body())).status).toBe(503);
  });
});

describe('PATCH /accounts/:id', () => {
  const add = async (o: Record<string, unknown> = {}) => (await request(app).post('/accounts').set(admin).send(body(o))).body.data.id as string;

  it('changes the name and caps, and disables, each with an audit row', async () => {
    const id = await add();
    const r1 = await request(app).patch(`/accounts/${id}`).set(admin).send({ display_name: 'Renamed', daily_cap_cents: 500, monthly_cap_cents: 5000 });
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ display_name: 'Renamed', daily_cap_cents: 500, monthly_cap_cents: 5000, status: 'needs_auth' });
    const r2 = await request(app).patch(`/accounts/${id}`).set(admin).send({ status: 'disabled' });
    expect(r2.body.data.status).toBe('disabled');
    const audit = (await h.pg.query<any>("SELECT detail FROM ad_audit WHERE action = 'account_update' ORDER BY at")).rows;
    expect(audit).toHaveLength(2);
    expect(audit[0].detail).toMatchObject({ old: { display_name: 'Meta main' }, new: { display_name: 'Renamed' } });
  });

  it('cannot activate, re-point the credential, or change the lane', async () => {
    const id = await add();
    for (const b of [{ status: 'active' }, { status: 'needs_auth' }, { credential_ref: NAMES.google }, { env: 'production' }, { platform: 'x_ads' }, {}]) {
      expect((await request(app).patch(`/accounts/${id}`).set(admin).send(b)).status).toBe(400);
    }
    expect((await h.pg.query<any>('SELECT status, env, credential_ref FROM ad_accounts WHERE id = $1', [id])).rows[0]).toEqual({ status: 'needs_auth', env: 'sandbox', credential_ref: NAMES.meta });
  });

  it('a production account cannot lose its caps', async () => {
    const id = await add({ platform_account_id: 'act_999', env: 'production', daily_cap_cents: 100, monthly_cap_cents: 1000 });
    expect((await request(app).patch(`/accounts/${id}`).set(admin).send({ daily_cap_cents: null })).status).toBe(400);
    expect((await request(app).patch(`/accounts/${id}`).set(admin).send({ monthly_cap_cents: 50 })).status).toBe(400);
    expect((await request(app).patch(`/accounts/${id}`).set(admin).send({ monthly_cap_cents: 2000 })).status).toBe(200);
  });

  it('refuses to disable an account whose plan is live (the kill sweep skips disabled accounts)', async () => {
    await seedAccount(h.pg);
    await seedPlan(h.pg, futurePlan(), { status: 'live' });
    const res = await request(app).patch(`/accounts/${ACCOUNT_ID}`).set(admin).send({ status: 'disabled' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('LIVE_PLAN');
    expect((await h.pg.query<any>('SELECT status FROM ad_accounts WHERE id = $1', [ACCOUNT_ID])).rows[0].status).not.toBe('disabled');
  });

  it('404 for an unknown or malformed id', async () => {
    expect((await request(app).patch('/accounts/nope').set(admin).send({ display_name: 'x' })).status).toBe(404);
    expect((await request(app).patch(`/accounts/${ACCOUNT_ID}`).set(admin).send({ display_name: 'x' })).status).toBe(404);
  });
});

describe('through the kill Lambda (the API database role cannot write ad_accounts)', () => {
  it('forwards the admin token and body, writes nothing itself, and maps answers', async () => {
    const calls: any[] = [];
    let answer: any = { ok: true, account: { id: 'abc', platform: 'meta_ads', platform_account_id: 'act_1', display_name: '', env: 'sandbox', status: 'needs_auth', credential: 'stored', daily_cap_cents: null, monthly_cap_cents: null } };
    const wired = createApp({ adapters, db: h.db, invokeAccount: async (token, action, id, b) => { calls.push({ token, action, id, b }); return answer; } });
    expect((await request(wired).post('/accounts').set(manager).send(body())).status).toBe(403);
    expect(calls).toEqual([]);
    const res = await request(wired).post('/accounts').set(admin).send(body());
    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe('abc');
    expect(calls[0]).toMatchObject({ token: 'tok', action: 'account_create', id: null });
    expect(await count()).toBe(0);
    expect((await h.pg.query("SELECT 1 FROM ad_audit WHERE action = 'account_create'")).rows).toHaveLength(0);
    answer = { ok: false, code: 'BAD_REQUEST', message: 'Wrong credential lane' };
    expect((await request(wired).post('/accounts').set(admin).send(body())).status).toBe(400);
    answer = { ok: false, code: 'DUPLICATE', message: 'dup' };
    expect((await request(wired).patch(`/accounts/${ACCOUNT_ID}`).set(admin).send({ display_name: 'x' })).status).toBe(409);
    expect(calls[calls.length - 1]).toMatchObject({ action: 'account_update', id: ACCOUNT_ID });
    answer = { ok: false, code: 'FORBIDDEN', message: 'no' };
    expect((await request(wired).post('/accounts').set(admin).send(body())).status).toBe(403);
    answer = { ok: false, code: 'SOMETHING', message: 'raw platform text' };
    const bad = await request(wired).post('/accounts').set(admin).send(body());
    expect(bad.status).toBe(502);
    expect(JSON.stringify(bad.body)).not.toContain('raw platform text');
  });
});

describe('runAccountWrite (the kill Lambda side)', () => {
  const ADMIN = { oid: LIVE_USER, email: 'a@x', roles: ['admin'] };
  const mk = (caller: any = ADMIN) => ({ db: h.db, secretNames: NAMES, verify: async (t: string) => { if (t !== 'good') throw new Error('bad'); return caller; } });

  it('an admin token creates and updates; the row and audit row are written', async () => {
    const out: any = await runAccountWrite(mk(), { action: 'account_create', token: 'good', body: body() });
    expect(out).toMatchObject({ ok: true, created: true, account: { status: 'needs_auth' } });
    const up: any = await runAccountWrite(mk(), { action: 'account_update', token: 'good', id: out.account.id, body: { display_name: 'N' } });
    expect(up.account.display_name).toBe('N');
    expect((await h.pg.query("SELECT 1 FROM ad_audit WHERE action IN ('account_create','account_update')")).rows).toHaveLength(2);
  });

  it('refuses a manager, a bad token, no token, owner_cli, and re-checks the lane', async () => {
    expect(await runAccountWrite(mk({ ...ADMIN, roles: ['marketing_manager'] }), { action: 'account_create', token: 'good', body: body() })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await runAccountWrite(mk(), { action: 'account_create', token: 'nope', body: body() })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runAccountWrite(mk(), { action: 'account_create', body: body() })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runAccountWrite(mk(), { action: 'account_create', source: 'owner_cli', body: body() } as any)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await runAccountWrite(mk(), { action: 'account_create', token: 'good', body: body({ platform: 'x_ads', platform_account_id: 'x_1', credential_ref: NAMES.x }) })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await runAccountWrite(mk(), { action: 'nope', token: 'good' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await count()).toBe(0);
  });
});
