import type { PGlite } from '@electric-sql/pglite';
import { FakeAdsAdapter, buildAdName } from '@frys/ads-core';
import { killAll, recheckDisabled, toAccount } from '../../src/core/killswitch-logic';
import type { QTx } from '../../src/core/repo';
import { runCreate } from '../../src/executor/create';
import { SYSTEM, TRUTH_DAILY_CALLS } from '../../src/executor/deps';
import { requestGoLive, runGoLive } from '../../src/executor/golive';
import { runSettle } from '../../src/executor/jobs';
import { checkAccountTruth, platformTruthCheck } from '../../src/executor/truth';
import { ALL_ON_SANDBOX, ACCOUNT_ID, LIVE_USER, PLAN_ID, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, type Harness } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); });

const SHORT = PLAN_ID.replace(/-/g, '').slice(0, 8);
const planStatus = async () => (await pg.query<any>('SELECT status FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0].status;
const flag = async (k: string) => (await pg.query<any>('SELECT value FROM ad_flags WHERE key = $1', [k])).rows[0]?.value;
const kinds = (r: { findings: Array<{ kind: string }> }) => r.findings.map((f) => f.kind);

async function live(h: Harness): Promise<void> {
  await seedPlan(pg, futurePlan());
  expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
  await requestGoLive(h.deps, h.queue, { plan_id: PLAN_ID, user: { id: LIVE_USER }, typed_short_id: SHORT });
  expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('done');
}
const account = async () => toAccount((await pg.query<any>('SELECT * FROM ad_accounts WHERE id = $1', [ACCOUNT_ID])).rows[0]);

describe('platform truth check', () => {
  test('a live plan with ACTIVE objects at the platform is fine: nothing paused, no finding', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    const r = await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(r).toMatchObject({ status: 'checked', active_seen: 3 });
    expect(r.findings).toEqual([]);
    expect(h.adapter.snapshot().filter((o) => o.type !== 'creative').every((o) => o.status === 'active')).toBe(true);
  });

  test('an object set ACTIVE in the platform screen while the plan is only created_paused is paused again', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan());
    await runCreate(h.deps, PLAN_ID);
    const campaign = h.adapter.snapshot().find((o) => o.type === 'campaign')!;
    h.adapter.activateExternally(campaign.id);
    const r = await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(kinds(r)).toEqual(['paused_unexpected_active']);
    expect(h.adapter.statusOf(campaign.id)).toBe('paused');
    expect((await pg.query<any>("SELECT 1 FROM ad_audit WHERE action = 'truth_alert'")).rows).toHaveLength(1);
  });

  test('an object that carries one of our plan tags but has no row is an orphan: paused', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan(), { status: 'created_paused' });
    const id = h.adapter.addForeignActive('act_1', buildAdName(futurePlan(), 'u9'));
    expect(kinds(await checkAccountTruth(h.deps, await account(), SYSTEM))).toEqual(['paused_orphan']);
    expect(h.adapter.statusOf(id)).toBe('paused');
  });

  test('an object made by hand is reported but left alone, unless truth_pause_foreign is on', async () => {
    const h = makeDeps(pg, db);
    const id = h.adapter.addForeignActive('act_1', 'Summer sale (by hand)');
    const first = await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(first.findings).toEqual([{ kind: 'foreign_active', platform_id: id, name: 'Summer sale (by hand)', paused: false }]);
    expect(h.adapter.statusOf(id)).toBe('active');
    await setFlags(pg, { truth_pause_foreign: 'true' });
    await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(h.adapter.statusOf(id)).toBe('paused');
  });

  test('with ads_enabled off, even a live plan is paused, and the read needs no flag', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    await setFlags(pg, { ads_enabled: 'false' });
    const r = await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(r.status).toBe('checked');
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });

  test('a plan the database calls live while nothing of it is ACTIVE is reported', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    const refs = (await pg.query<any>('SELECT * FROM ad_platform_refs')).rows.map((r) => ({ platform: 'meta_ads' as const, account_id: 'act_1', ref_type: r.ref_type, platform_id: r.platform_id, name: r.name, status: 'active' as const, unit_key: r.unit_key }));
    await h.adapter.pause(refs, { fetch: h.deps.fetch, now: h.deps.now, account: { platform_account_id: 'act_1', env: 'sandbox' } });
    expect(kinds(await checkAccountTruth(h.deps, await account(), SYSTEM))).toEqual(['live_not_active_at_platform']);
  });

  test('the daily budget for truth checks stops the listing', async () => {
    const h = makeDeps(pg, db);
    for (let i = 0; i < TRUTH_DAILY_CALLS; i++) expect((await checkAccountTruth(h.deps, await account(), SYSTEM)).status).toBe('checked');
    expect((await checkAccountTruth(h.deps, await account(), SYSTEM)).status).toBe('skipped_budget');
    expect(h.adapter.callCount('list_active')).toBe(TRUTH_DAILY_CALLS);
  });

  test('accounts that are not active are skipped; a listing error is reported, not thrown', async () => {
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'list_active', kind: 'auth' }] } });
    expect((await platformTruthCheck(h.deps, SYSTEM))[0]).toMatchObject({ status: 'error', error: { kind: 'auth' } });
    await pg.query("UPDATE ad_accounts SET status = 'needs_auth'");
    expect(await platformTruthCheck(h.deps, SYSTEM)).toEqual([]);
  });
});

describe('kill switch logic', () => {
  async function twoPlatforms(over: Parameters<typeof makeDeps>[2] = {}) {
    const google = new FakeAdsAdapter({ platform: 'google_ads', channels: ['demand_gen'] });
    await seedAccount(pg, { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', platform: 'google_ads', account: 'g_1' });
    const h = makeDeps(pg, db, { ...over, extraAdapters: [google] });
    return { h, google };
  }

  test('flag off first, then every account paused, ours and foreign, live plans marked killed; works with all flags off', async () => {
    const { h, google } = await twoPlatforms();
    await live(h);
    const foreign = google.addForeignActive('g_1', 'by hand');
    await setFlags(pg, { ads_enabled: 'false', 'enabled:meta_ads': 'false' });
    await pg.query("UPDATE ad_flags SET value = 'true' WHERE key = 'ads_enabled'");
    const rep = await killAll(h.deps, { actor: 'owner', actor_type: 'owner_cli' });
    expect(rep).toMatchObject({ flag_off: true, all_ok: true, plans_killed: 1 });
    expect(await flag('ads_enabled')).toBe('false');
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect(google.statusOf(foreign)).toBe('paused');
    expect(await planStatus()).toBe('killed');
    expect((await pg.query<any>("SELECT 1 FROM ad_audit WHERE action = 'flag_set'")).rows.length).toBeGreaterThan(0);
  });

  test('one adapter failing does not stop the others, and the failure is reported', async () => {
    const { h, google } = await twoPlatforms({ adapter: { faults: [{ op: 'list_active', kind: 'transient' }] } });
    const foreign = google.addForeignActive('g_1', 'by hand');
    const rep = await killAll(h.deps, { actor: 'owner', actor_type: 'owner_cli' });
    expect(rep.all_ok).toBe(false);
    expect(rep.accounts.find((a) => a.platform === 'meta_ads')?.error?.kind).toBe('transient');
    expect(google.statusOf(foreign)).toBe('paused');
  });

  test('an audit table that cannot be written never stops a pause', async () => {
    const { h, google } = await twoPlatforms();
    const foreign = google.addForeignActive('g_1', 'by hand');
    const broken: QTx = { query: async (t, p) => { if (t.includes('INSERT INTO ad_audit')) throw new Error('audit down'); return db.query(t, p); }, transaction: (fn) => db.transaction(fn) };
    const rep = await killAll({ ...h.deps, db: broken }, { actor: 'owner', actor_type: 'owner_cli' });
    expect(google.statusOf(foreign)).toBe('paused');
    expect(rep.accounts.every((a) => a.audit_failed)).toBe(true);
  });

  test('the recheck pauses a plan the database calls live while ads are off', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    await setFlags(pg, { ads_enabled: 'false' });
    expect((await recheckDisabled(h.deps, SYSTEM)).map((r) => r.ok)).toEqual([true]);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect(await planStatus()).toBe('killed');
    expect(await recheckDisabled(h.deps, SYSTEM)).toEqual([]);
  });
});

describe('spend caps after a settle', () => {
  test('a warning once at 80%, a stop past 100%: plan paused and the platform flag off', async () => {
    const h = makeDeps(pg, db);
    await live(h); // reserve 1000 of max 1500
    await runSettle(h.deps, PLAN_ID, 1_300);
    await runSettle(h.deps, PLAN_ID, 1_300);
    expect((await pg.query<any>("SELECT 1 FROM ad_audit WHERE action = 'cap_warning'")).rows).toHaveLength(1);
    expect(await planStatus()).toBe('live');
    await runSettle(h.deps, PLAN_ID, 1_600);
    expect(await planStatus()).toBe('paused');
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect(await flag('enabled:meta_ads')).toBe('false');
  });
});
