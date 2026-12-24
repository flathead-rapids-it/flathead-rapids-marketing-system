// Plan, flag, spend, account and kill routes (slice R1). Real migrations on PGlite, the fake adapter, a fake queue and a fake kill
// invoker. No network, no secret, nothing applied.
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

// Sign-in stand-in: who is calling comes from headers, and the role gate behaves like the real one.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in' });
    const roles = String(req.headers['x-roles'] ?? 'marketing_manager').split(',').filter(Boolean);
    req.user = { oid: String(req.headers['x-oid']), name: String(req.headers['x-name'] ?? ''), email: '', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { createApp } from '../src/app';
import { buildRegistry } from '../src/adapters/index';
import { FakeAdsAdapter } from '@frys/ads-core';
import { ACCOUNT_ID, APPROVER, CREATOR, LIVE_USER, futurePlan, openDb, resetDb, seedAccount, seedPlan, setFlags } from './executor/harness';

const ORIGIN = 'https://marketing.flatheadrapids.com';
const ALICE = CREATOR; // makes plans
const BOB = APPROVER; // approves
const CARL = LIVE_USER; // admin, goes live
const as = (oid: string, roles = 'marketing_manager', name = 'Person') => ({ Authorization: 'Bearer x', 'x-oid': oid, 'x-roles': roles, 'x-name': name });
const alice = as(ALICE, 'marketing_manager', 'Alice');
const bob = as(BOB, 'marketing_manager', 'Bob');
const carl = as(CARL, 'admin', 'Carl');

const adapters = buildRegistry([{ name: 'fake', mod: { createAdapter: () => new FakeAdsAdapter() } }]);
let h: Awaited<ReturnType<typeof openDb>>;
let sent: Array<{ job_id: string; dedup_id: string }>;
let killCalls: Array<{ token: string; reason: string }>;
let killAnswer: () => Promise<any>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => { h = await openDb(); });
beforeEach(async () => {
  await resetDb(h.pg);
  await seedAccount(h.pg);
  sent = [];
  killCalls = [];
  killAnswer = async () => ({ ok: true, accounts: [{ account_id: ACCOUNT_ID, outcome: 'paused', paused: 2 }], needs_auth: [], plans_killed: 1, flag: { written: true } });
  app = createApp({
    adapters, db: h.db, queue: { send: async (m) => { sent.push(m); } },
    invokeKill: async (token, reason) => { killCalls.push({ token, reason }); return killAnswer(); },
  });
});

/** The Studio rows a plan's creative points at (one master, one variant). Approving checks them. */
async function seedCreative(o: { consent?: string; status?: string; stale?: string | null } = {}): Promise<void> {
  const master = '00000000-0000-4000-8000-00000000cafe';
  await h.pg.query("INSERT INTO creative_masters (id, name, kind, source, consent_state, created_by) VALUES ($1, 'm', 'image', '{}'::jsonb, $2, 'test') ON CONFLICT (id) DO NOTHING", [master, o.consent ?? 'clear']);
  await h.pg.query(
    `INSERT INTO creative_variants (id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, stale_reason, storage_key, width, height, size_bytes, copy_used)
     VALUES ($1, $2, 1, 1, 'fake.x', '1', 'h0', $3, $4, 'k', 1080, 1080, 1000, '{}'::jsonb) ON CONFLICT (id) DO NOTHING`,
    [futurePlan().creative.asset_variant_ids[0], master, o.status ?? 'valid', o.stale ?? null],
  );
}

/** A complete draft made through the API, so the route code does the writing. */
async function completeDraft(by = alice, creative: Parameters<typeof seedCreative>[0] | null = {}): Promise<string> {
  if (creative) await seedCreative(creative);
  const id = (await request(app).post('/plans').set(by).send({})).body.data.id as string;
  const p = futurePlan();
  const res = await request(app).patch(`/plans/${id}`).set(by).send({
    name: p.name, channels: p.channels, account_id: ACCOUNT_ID, objective_type: p.objective_type, geo: p.geo, special_ad_categories: [],
    schedule: p.schedule, budget: p.budget, max_total_cents: p.max_total_cents, creative: p.creative,
  });
  expect(res.status).toBe(200);
  return id;
}

describe('preflight and sign-in', () => {
  it('answers OPTIONS 204 with no sign-in on every router', async () => {
    for (const p of ['/plans', `/plans/${'a'.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, '/plans/x/go-live', '/accounts', '/flags', '/flags/ads_enabled', '/spend', '/kill']) {
      const res = await request(app).options(p).set('Origin', ORIGIN).set('Access-Control-Request-Method', 'PUT').set('Access-Control-Request-Headers', 'authorization');
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    }
  });

  it('refuses every route with no sign-in, and a volunteer', async () => {
    const calls: Array<[string, string]> = [['get', '/plans'], ['post', '/plans'], ['get', '/accounts'], ['get', '/flags'], ['put', '/flags/ads_enabled'], ['get', '/spend'], ['post', '/kill'], ['post', `/plans/${PLAN}/approve`]];
    for (const [m, p] of calls) {
      expect((await (request(app) as any)[m](p)).status).toBe(401);
      expect((await (request(app) as any)[m](p).set(as(ALICE, 'volunteer'))).status).toBe(403);
    }
  });

  it('answers 503 when no database is wired', async () => {
    const bare = createApp({ adapters });
    expect((await request(bare).get('/plans').set(alice)).status).toBe(503);
    expect((await request(bare).get('/flags').set(alice)).body.code).toBe('NOT_CONFIGURED');
  });
});
const PLAN = '3f2a9c1e-5b7d-4e8a-9c0b-1d2e3f4a5b6c';

describe('plans', () => {
  it('makes a draft, edits it, and shows names and the portal status', async () => {
    const id = await completeDraft();
    const d = (await request(app).get(`/plans/${id}`).set(bob)).body.data;
    expect(d.plan).toMatchObject({ id, status: 'draft', special_ad_answered: true, version: 2, created_by: { id: ALICE, name: 'Alice' }, account_id: ACCOUNT_ID, env: 'sandbox' });
    expect(d.plan.creative).not.toHaveProperty('special_ad_answered');
    expect(d.audit.some((a: any) => a.action === 'plan_created' && a.actor === 'Alice')).toBe(true);
    expect(d.readback).toBeNull();
    expect((await h.pg.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM ad_plan_versions WHERE plan_id = $1', [id])).rows[0].n).toBe(1);
  });

  it('refuses an unknown key, bad types, a bad id, and an edit when not a draft', async () => {
    const id = (await request(app).post('/plans').set(alice).send({})).body.data.id;
    expect((await request(app).patch(`/plans/${id}`).set(alice).send({ status: 'live' })).status).toBe(400);
    expect((await request(app).patch(`/plans/${id}`).set(alice).send({ budget: { kind: 'daily', amount_cents: -5 } })).status).toBe(400);
    expect((await request(app).patch(`/plans/${id}`).set(alice).send({ account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb' })).status).toBe(400);
    expect((await request(app).get('/plans/not-an-id').set(alice)).status).toBe(404);
    expect((await request(app).get(`/plans/${PLAN}`).set(alice)).status).toBe(404);
    await h.pg.query("UPDATE ad_plans SET status = 'approved' WHERE id = $1", [id]);
    expect((await request(app).patch(`/plans/${id}`).set(alice).send({ name: 'x' })).body.code).toBe('NOT_DRAFT');
  });

  it('the creator cannot approve; another person can; an incomplete plan cannot', async () => {
    const id = await completeDraft();
    const self = await request(app).post(`/plans/${id}/approve`).set(alice).send({});
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('SELF_APPROVAL');
    const blank = (await request(app).post('/plans').set(alice).send({})).body.data.id;
    const bad = await request(app).post(`/plans/${blank}/approve`).set(bob).send({});
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_PLAN');
    const ok = await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'approved', approved_by: { id: BOB, name: 'Bob' } });
    expect((await request(app).post(`/plans/${id}/approve`).set(bob).send({})).status).toBe(409);
  });

  it('M2: a person who edited a plan cannot approve it or go live on it, even when not the creator', async () => {
    await seedCreative();
    const id = (await request(app).post('/plans').set(alice).send({})).body.data.id; // Alice only presses New
    const p = futurePlan();
    const edit = await request(app).patch(`/plans/${id}`).set(bob).send({
      name: p.name, channels: p.channels, account_id: ACCOUNT_ID, objective_type: p.objective_type, geo: p.geo, special_ad_categories: [],
      schedule: p.schedule, budget: p.budget, max_total_cents: p.max_total_cents, creative: p.creative,
    });
    expect(edit.status).toBe(200);
    const no = await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    expect(no.status).toBe(403);
    expect(no.body.code).toBe('EDITOR_CANNOT_APPROVE');
    // Alice made the empty draft and never edited it: she is the creator, so she is refused as creator, not as editor.
    expect((await request(app).post(`/plans/${id}/approve`).set(alice).send({})).body.code).toBe('SELF_APPROVAL');
    // A third person approves.
    const dana = as('d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4', 'marketing_manager', 'Dana');
    expect((await request(app).post(`/plans/${id}/approve`).set(dana).send({})).status).toBe(200);
    // An admin who edited the plan may not press Go live either.
    const adminEdit = await request(app).patch(`/plans/${await completeDraft()}`).set(carl).send({ name: 'x' });
    expect(adminEdit.status).toBe(200);
    const id2 = adminEdit.body.data.id;
    await h.pg.query("UPDATE ad_plans SET status = 'approved' WHERE id = $1", [id2]);
    await setFlags(h.pg, { ads_enabled: 'true', live_allowed: 'true' });
    const live = await request(app).post(`/plans/${id2}/go-live`).set(carl).send({ confirm: id2.slice(0, 8) });
    expect(live.status).toBe(403);
    expect(live.body.code).toBe('EDITOR_CANNOT_GO_LIVE');
  });

  it('a plan cannot be approved while its creative is missing, unchecked, stale or consent-blocked (M6)', async () => {
    const cases: Array<[Parameters<typeof seedCreative>[0] | null, string]> = [
      [null, 'CREATIVE_MISSING'],
      [{ status: 'invalid' }, 'CREATIVE_CHECKS'],
      [{ consent: 'unknown' }, 'CREATIVE_CONSENT'],
      [{ stale: 'media_changed' }, 'CREATIVE_STALE'],
    ];
    for (const [creative, code] of cases) {
      await h.pg.exec('DELETE FROM ad_plans; DELETE FROM creative_variants; DELETE FROM creative_masters;');
      const id = await completeDraft(alice, creative);
      const res = await request(app).post(`/plans/${id}/approve`).set(bob).send({});
      expect([res.status, res.body.code]).toEqual([400, code]);
      expect(((await h.pg.query('SELECT status FROM ad_plans WHERE id = $1', [id])).rows[0] as { status: string }).status).toBe('draft');
    }
  });

  it('a plan with zero creative variants cannot be approved (validatePlan no_assets runs on approve)', async () => {
    const id = await completeDraft(alice, null);
    const p = futurePlan();
    await request(app).patch(`/plans/${id}`).set(alice).send({ creative: { ...p.creative, asset_variant_ids: [] } });
    const res = await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    expect([res.status, res.body.code]).toEqual([400, 'INVALID_PLAN']);
    expect(res.body.issues?.map((i: any) => i.code) ?? res.body.details?.issues?.map((i: any) => i.code)).toContain('no_assets');
    expect(((await h.pg.query('SELECT status FROM ad_plans WHERE id = $1', [id])).rows[0] as { status: string }).status).toBe('draft');
  });

  it('a plan whose special ad question is unanswered cannot be approved', async () => {
    const id = await completeDraft();
    await request(app).patch(`/plans/${id}`).set(alice).send({ special_ad_answered: false });
    const res = await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    expect(res.status).toBe(400);
    expect(res.body.issues.map((i: any) => i.code)).toContain('special_ad_categories_unanswered');
  });

  it('create queues one job, and only for an approved plan with ads on', async () => {
    const id = await completeDraft();
    expect((await request(app).post(`/plans/${id}/create`).set(bob).send({})).status).toBe(409);
    await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    const off = await request(app).post(`/plans/${id}/create`).set(bob).send({});
    expect(off.body.code).toBe('ADS_OFF');
    await setFlags(h.pg, { ads_enabled: 'true' });
    expect((await request(app).post(`/plans/${id}/create`).set(bob).send({})).status).toBe(200);
    await request(app).post(`/plans/${id}/create`).set(bob).send({});
    expect(sent).toHaveLength(2); // the nudge goes out each time, the job row is one (same key)
    expect((await h.pg.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM ad_jobs WHERE job_type = 'create'")).rows[0].n).toBe(1);
  });

  it('lists with filters, and refuses a bad filter', async () => {
    const a = await completeDraft();
    await request(app).post('/plans').set(alice).send({});
    expect((await request(app).get('/plans').set(bob)).body.data).toHaveLength(2);
    expect((await request(app).get('/plans?platform=meta_ads&status=draft').set(bob)).body.data).toHaveLength(2);
    expect((await request(app).get('/plans?status=active').set(bob)).body.data).toHaveLength(0);
    expect((await request(app).get('/plans?status=bogus').set(bob)).status).toBe(400);
    expect((await request(app).get("/plans?platform=x'; --").set(bob)).status).toBe(400);
    expect((await request(app).get('/plans?objective=nope').set(bob)).status).toBe(400);
    void a;
  });

  it('reopen sends a failed plan back to draft and voids the approval', async () => {
    const id = await completeDraft();
    await request(app).post(`/plans/${id}/approve`).set(bob).send({});
    await h.pg.query("UPDATE ad_plans SET status = 'failed' WHERE id = $1", [id]);
    const res = await request(app).post(`/plans/${id}/reopen`).set(alice).send({});
    expect(res.body.data).toMatchObject({ status: 'draft', approved_by: null });
    expect((await request(app).post(`/plans/${id}/reopen`).set(alice).send({})).status).toBe(409);
  });

  it('pause queues a job for a live plan; end needs a paused plan', async () => {
    await seedPlan(h.pg, futurePlan(), { status: 'live' });
    expect((await request(app).post(`/plans/${PLAN}/end`).set(bob).send({})).status).toBe(409);
    expect((await request(app).post(`/plans/${PLAN}/pause`).set(bob).send({})).status).toBe(200);
    expect((await h.pg.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM ad_jobs WHERE job_type = 'pause'")).rows[0].n).toBe(1);
    await h.pg.query("UPDATE ad_plans SET status = 'paused'");
    expect((await request(app).post(`/plans/${PLAN}/end`).set(bob).send({})).body.data.status).toBe('ended');
  });

  it('readback answers what was recorded at create, or 409', async () => {
    await seedPlan(h.pg, futurePlan(), { status: 'created_paused' });
    expect((await request(app).post(`/plans/${PLAN}/readback`).set(bob).send({})).status).toBe(409);
    await h.pg.query("INSERT INTO ad_audit (id, actor, action, phase, plan_id, detail) VALUES (gen_random_uuid(), 'executor', 'created_paused', 'note', $1, $2::jsonb)", [PLAN, JSON.stringify({ units: ['u1'], resolution_hash: 'h' })]);
    await h.pg.query("INSERT INTO ad_platform_refs (id, plan_id, platform, ref_type, platform_id, unit_key, name, state) VALUES (gen_random_uuid(), $1, 'meta_ads', 'ad', 'p1', 'u1', 'Ad 1', 'active')", [PLAN]);
    const res = await request(app).post(`/plans/${PLAN}/readback`).set(bob).send({});
    expect(res.body.data).toEqual([expect.objectContaining({ unit_key: 'u1', match: false, not_paused: ['p1'] })]);
  });
});

describe('go live', () => {
  const ready = async () => {
    await seedPlan(h.pg, futurePlan(), { status: 'created_paused', approved_by: BOB });
    await h.pg.query("UPDATE ad_plans SET creative = creative || '{\"special_ad_answered\": true}'::jsonb");
    await h.pg.query("INSERT INTO ad_audit (id, actor, action, phase, plan_id, detail) VALUES (gen_random_uuid(), 'executor', 'created_paused', 'note', $1, $2::jsonb)", [PLAN, JSON.stringify({ units: ['u1'], resolution_hash: 'h' })]);
    await setFlags(h.pg, { ads_enabled: 'true', live_allowed: 'true' });
  };
  const go = (who: Record<string, string>, confirm: unknown = '3f2a9c1e') => request(app).post(`/plans/${PLAN}/go-live`).set(who).send({ confirm });

  it('needs an admin, a person who is not the creator, the typed id, and the switches on', async () => {
    await ready();
    expect((await go(bob)).status).toBe(403); // staff, not admin
    expect((await go(as(ALICE, 'admin'))).body.code).toBe('SELF_GO_LIVE');
    expect((await go(carl, 'wrong')).body.code).toBe('SHORT_ID');
    expect((await go(carl, 12)).status).toBe(400);
    await setFlags(h.pg, { live_allowed: 'false' });
    expect((await go(carl)).body.code).toBe('LIVE_NOT_ALLOWED');
    await setFlags(h.pg, { live_allowed: 'true', ads_enabled: 'false' });
    expect((await go(carl)).body.code).toBe('ADS_OFF');
    expect(sent).toHaveLength(0);
  });

  it('refuses when special ad categories are unanswered or the account is not active', async () => {
    await ready();
    await h.pg.query("UPDATE ad_accounts SET status = 'needs_auth'");
    expect((await go(carl)).body.code).toBe('ACCOUNT_NOT_ACTIVE');
    await h.pg.query("UPDATE ad_accounts SET status = 'active'");
    await h.pg.query("UPDATE ad_plans SET creative = creative || '{\"special_ad_answered\": false}'::jsonb");
    expect((await go(carl)).body.code).toBe('SPECIAL_CATEGORIES_UNANSWERED');
  });

  it('queues the go-live job, records who asked, and a second press does not queue another', async () => {
    await ready();
    const res = await go(carl);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ db_status: 'live_requested', went_live_by: { id: CARL, name: 'Carl' } });
    expect(sent).toHaveLength(1);
    expect((await go(carl)).status).toBe(409);
    const rec = (await h.pg.query<any>("SELECT actor, detail FROM ad_audit WHERE action = 'go_live'")).rows;
    expect(rec).toHaveLength(1);
    expect(rec[0].actor).toBe(CARL);
  });
});

describe('flags, accounts, spend', () => {
  it('H3: with a flag invoker wired, the API never writes ad_flags itself; the admin token goes to the kill Lambda', async () => {
    const calls: Array<{ token: string; key: string; value: string }> = [];
    let answer: any = { ok: true };
    const wired = createApp({ adapters, db: h.db, invokeSetFlag: async (token, key, value) => { calls.push({ token, key, value }); return answer; } });
    expect((await request(wired).put('/flags/ads_enabled').set(bob).send({ value: true })).status).toBe(403);
    expect((await request(wired).put('/flags/spend_lock').set(carl).send({ value: false })).status).toBe(404);
    expect((await request(wired).put('/flags/monthly_cap_cents').set(carl).send({ value: -1 })).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await request(wired).put('/flags/live_allowed').set(carl).send({ value: true })).status).toBe(200);
    expect(calls).toEqual([{ token: 'x', key: 'live_allowed', value: 'true' }]);
    expect((await h.pg.query("SELECT value FROM ad_flags WHERE key = 'live_allowed'")).rows.every((r: any) => r.value !== 'true')).toBe(true); // the API wrote nothing
    expect((await h.pg.query("SELECT 1 FROM ad_audit WHERE action = 'flag_set'")).rows).toHaveLength(0);
    answer = { ok: false, code: 'FORBIDDEN' };
    expect((await request(wired).put('/flags/live_allowed').set(carl).send({ value: true })).status).toBe(403);
    answer = { ok: false, code: 'BAD_REQUEST' };
    expect((await request(wired).put('/flags/live_allowed').set(carl).send({ value: true })).status).toBe(502);
  });

  it('reads flags; only an admin writes one; each write leaves an audit row', async () => {
    expect((await request(app).get('/flags').set(bob)).body.data).toMatchObject({ ads_enabled: false, live_allowed: false, monthly_cap_cents: 0, platforms: {} });
    expect((await request(app).put('/flags/ads_enabled').set(bob).send({ value: true })).status).toBe(403);
    const res = await request(app).put('/flags/ads_enabled').set(carl).send({ value: true });
    expect(res.body.data.ads_enabled).toBe(true);
    const audit = (await h.pg.query<any>("SELECT actor, actor_type, detail FROM ad_audit WHERE action = 'flag_set'")).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor: CARL, actor_type: 'user' });
    expect(audit[0].detail).toMatchObject({ key: 'ads_enabled', old: 'false', new: 'true' });
    expect((await request(app).put('/flags/enabled:meta_ads').set(carl).send({ value: true })).body.data.platforms).toEqual({ meta_ads: true });
    expect((await request(app).put('/flags/monthly_cap_cents').set(carl).send({ value: 5000 })).body.data.monthly_cap_cents).toBe(5000);
  });

  it('refuses a bad value, an unknown flag, and spend_lock', async () => {
    const put = (k: string, value: unknown) => request(app).put(`/flags/${k}`).set(carl).send({ value });
    expect((await put('ads_enabled', 'true')).status).toBe(400);
    expect((await put('monthly_cap_cents', -1)).status).toBe(400);
    expect((await put('monthly_cap_cents', 1.5)).status).toBe(400);
    expect((await put('spend_lock', true)).status).toBe(404);
    expect((await put('enabled:nowhere', true)).status).toBe(404);
    expect((await put('whatever', true)).status).toBe(404);
  });

  it('lists accounts and never shows a credential name', async () => {
    const res = await request(app).get('/accounts').set(bob);
    expect(res.body.data).toEqual([expect.objectContaining({ id: ACCOUNT_ID, credential: 'stored', env: 'sandbox', status: 'active' })]);
    expect(JSON.stringify(res.body)).not.toContain('frys/ads');
  });

  it('shows this month spend per account and plan, and leaves sandbox rows out', async () => {
    await seedPlan(h.pg, futurePlan(), { status: 'live' });
    const m = new Date().toISOString().slice(0, 7);
    await h.pg.query("INSERT INTO ad_spend (id, month, plan_id, account_id, kind, cents) VALUES (gen_random_uuid(), $1, $2, $3, 'reserve', 700)", [m, PLAN, ACCOUNT_ID]);
    await h.pg.query("INSERT INTO ad_spend (id, month, plan_id, account_id, kind, cents, tag) VALUES (gen_random_uuid(), $1, $2, $3, 'reserve', 900, 'sandbox')", [m, PLAN, ACCOUNT_ID]);
    await setFlags(h.pg, { monthly_cap_cents: '10000' });
    const d = (await request(app).get('/spend').set(bob)).body.data;
    expect(d).toMatchObject({ month: m, total_cents: 700, cap_cents: 10000 });
    expect(d.accounts[0]).toMatchObject({ account_id: ACCOUNT_ID, cents: 700 });
    expect(d.plans[0]).toMatchObject({ plan_id: PLAN, cents: 700 });
  });
});

describe('kill', () => {
  it('is admin only and needs confirm:true', async () => {
    expect((await request(app).post('/kill').set(bob).send({ confirm: true })).status).toBe(403);
    expect((await request(app).post('/kill').set(carl).send({})).status).toBe(400);
    expect(killCalls).toHaveLength(0);
  });

  it('calls the kill Lambda with the caller token and maps the answer', async () => {
    killAnswer = async () => ({ ok: false, accounts: [{ account_id: ACCOUNT_ID, outcome: 'paused', paused: 2 }, { account_id: 'b', outcome: 'needs_auth', paused: 0 }], needs_auth: ['b'], plans_killed: 1, flag: { written: true } });
    const res = await request(app).post('/kill').set(carl).send({ confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ paused: 2, failed: [{ account_id: 'b', reason: 'needs_auth' }], needs_auth: ['b'] });
    expect(killCalls).toEqual([{ token: 'x', reason: `portal kill by ${CARL}` }]);
  });

  it('says so plainly when the Lambda cannot be reached, without its error text', async () => {
    killAnswer = async () => { throw new Error('secret-ish text from aws'); };
    const res = await request(app).post('/kill').set(carl).send({ confirm: true });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('KILL_NOT_REACHED');
    expect(JSON.stringify(res.body)).not.toContain('secret-ish');
  });

  it('passes on a refusal from the Lambda as 403, and 503 when it is not connected', async () => {
    killAnswer = async () => ({ ok: false, code: 'FORBIDDEN' });
    expect((await request(app).post('/kill').set(carl).send({ confirm: true })).status).toBe(403);
    const none = createApp({ adapters, db: h.db });
    expect((await request(none).post('/kill').set(carl).send({ confirm: true })).status).toBe(503);
  });
});

describe('master creative on a plan', () => {
  const MASTER = '7a000000-0000-4000-8000-000000000001';
  it('starts empty, saves, returns, lists and clears it', async () => {
    const id = await completeDraft();
    expect((await request(app).get(`/plans/${id}`).set(alice)).body.data.plan.master_creative_id).toBeNull();
    const set = await request(app).patch(`/plans/${id}`).set(alice).send({ master_creative_id: MASTER.toUpperCase() });
    expect(set.status).toBe(200);
    expect(set.body.data.master_creative_id).toBe(MASTER);
    expect((await request(app).get('/plans').set(alice)).body.data.find((p: any) => p.id === id).master_creative_id).toBe(MASTER);
    const clear = await request(app).patch(`/plans/${id}`).set(alice).send({ master_creative_id: null });
    expect(clear.body.data.master_creative_id).toBeNull();
  });
  it('refuses a value that is not an id', async () => {
    const id = await completeDraft();
    for (const v of ['nope', 5, '']) expect((await request(app).patch(`/plans/${id}`).set(alice).send({ master_creative_id: v })).status).toBe(400);
  });
  it('cannot change after the plan leaves draft', async () => {
    const id = await completeDraft();
    expect((await request(app).post(`/plans/${id}/approve`).set(bob).send({})).status).toBe(200);
    const res = await request(app).patch(`/plans/${id}`).set(alice).send({ master_creative_id: MASTER });
    expect(res.body.code).toBe('NOT_DRAFT');
  });
});
