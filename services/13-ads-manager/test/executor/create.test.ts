import type { PGlite } from '@electric-sql/pglite';
import type { QTx } from '../../src/core/repo';
import { runCreate } from '../../src/executor/create';
import { ALL_ON_SANDBOX, PLAN_ID, APPROVER, CREATOR, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, type Harness } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); });

const status = async () => (await pg.query<any>('SELECT status, last_error FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0];
const noPlatformCalls = (h: Harness) => expect(h.adapter.calls).toEqual([]);
/** A database handle that runs `hook` before every statement, so a test can break one thing. */
const spy = (hook: (text: string, n: number) => void | Promise<void>): QTx => {
  let n = 0;
  return {
    query: async (t, p) => { await hook(t, ++n); return db.query(t, p); },
    transaction: (fn) => db.transaction(fn),
  };
};

test('happy path: approved -> created_paused, every object paused, refs and audit rows written', async () => {
  await seedPlan(pg, futurePlan());
  const h = makeDeps(pg, db);
  expect(await runCreate(h.deps, PLAN_ID)).toEqual({ state: 'done' });
  expect((await status()).status).toBe('created_paused');
  const objs = h.adapter.snapshot();
  expect(objs).toHaveLength(4); // campaign, group, ad and the uploaded creative
  expect(objs.every((o) => o.status === 'paused')).toBe(true);
  expect((await pg.query<any>('SELECT * FROM ad_platform_refs WHERE plan_id = $1', [PLAN_ID])).rows).toHaveLength(4);
  // every platform call has a started row and a finished row with the same call_id
  const { rows } = await pg.query<any>("SELECT call_id, phase, result FROM ad_audit WHERE action LIKE 'call:%'");
  const ids = new Set(rows.map((r: any) => r.call_id));
  expect(ids.size).toBe(h.adapter.calls.length);
  for (const id of ids) expect(rows.filter((r: any) => r.call_id === id).map((r: any) => r.phase).sort()).toEqual(['finished', 'started']);
  expect((await pg.query<any>("SELECT detail FROM ad_audit WHERE action = 'created_paused'")).rows[0].detail.resolution_hash).toMatch(/^[0-9a-f]{64}$/);
});

test('a daily budget is sent to the platform as a LIFETIME budget (daily x days) and the plan has an end date', async () => {
  await seedPlan(pg, futurePlan()); // 500 a day, 2 days
  const h = makeDeps(pg, db);
  await runCreate(h.deps, PLAN_ID);
  expect(h.adapter.snapshot().find((o) => o.type === 'group')!.budget_cents).toBe(1_000);
});

test('a plan whose lifetime budget is over max_total_cents is refused before any platform call', async () => {
  await seedPlan(pg, futurePlan({ max_total_cents: 900 }));
  const h = makeDeps(pg, db);
  const r = await runCreate(h.deps, PLAN_ID);
  expect(r.state).toBe('failed');
  expect(r.error).toMatch(/max_total_cents/);
  noPlatformCalls(h);
});

describe('flags are checked before EVERY platform call', () => {
  test.each([
    ['ads_enabled off', { ads_enabled: 'false' }],
    ['platform flag off', { 'enabled:meta_ads': 'false' }],
  ])('%s: no platform call, plan goes back to approved', async (_n, flags) => {
    await seedPlan(pg, futurePlan());
    await setFlags(pg, flags);
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    noPlatformCalls(h);
    expect((await status()).status).toBe('approved');
  });

  test('a platform flag that was never set counts as off', async () => {
    await seedPlan(pg, futurePlan());
    await pg.query("DELETE FROM ad_flags WHERE key = 'enabled:meta_ads'");
    const h = makeDeps(pg, db);
    await runCreate(h.deps, PLAN_ID);
    noPlatformCalls(h);
  });

  test('the ADS_ENABLED environment switch alone also stops everything', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { env: { ADS_ENABLED: 'false', ADS_LIVE_ALLOWED: 'true' } });
    await runCreate(h.deps, PLAN_ID);
    noPlatformCalls(h);
  });

  test('switched off in the middle of a create: the next call is refused, made objects stay paused, plan failed', async () => {
    await seedPlan(pg, futurePlan());
    let flipped = false;
    const h = makeDeps(pg, db, {
      db: spy(async (t) => { if (!flipped && t.includes('INSERT INTO ad_platform_refs')) { flipped = true; await pg.query("UPDATE ad_flags SET value = 'false' WHERE key = 'ads_enabled'"); } }),
    });
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(h.adapter.callCount('create')).toBe(1); // the second create call never went out
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect((await status()).status).toBe('failed');
  });

  test('lanes: a sandbox account is refused while test_run is off', async () => {
    await seedPlan(pg, futurePlan());
    await setFlags(pg, { test_run: 'false' });
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/test_run/);
    noPlatformCalls(h);
  });
});

describe('audit comes first', () => {
  test('if the started row cannot be written, no platform call is made', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { db: spy((t) => { if (t.includes('INSERT INTO ad_audit') && t.includes("'started'")) throw new Error('audit down'); }) });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    noPlatformCalls(h);
  });

  test('if a finished row cannot be written the plan moves to failed_audit', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { db: spy((t) => { if (t.includes('INSERT INTO ad_audit') && t.includes("'finished'")) throw new Error('audit down'); }) });
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.error).toMatch(/failed_audit/);
    expect((await status()).status).toBe('failed_audit');
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });
});

describe('hard preconditions', () => {
  test('special_ad_categories must be a list: a missing one is refused', async () => {
    await seedPlan(pg, futurePlan());
    await pg.query("UPDATE ad_plans SET special_ad_categories = 'null'::jsonb");
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/special_ad_categories_required/);
    noPlatformCalls(h);
  });

  test('a plan in a special ad category (housing, credit, ...) is not run by the executor', async () => {
    await seedPlan(pg, futurePlan({ special_ad_categories: ['housing'] }));
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/special ad categories/);
    noPlatformCalls(h);
  });

  test('consent: not ok and a thrown error both refuse', async () => {
    for (const consent of [async () => ({ ok: false, reason: 'minor without release' }), async (): Promise<{ ok: boolean }> => { throw new Error('consent service down'); }]) {
      await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); await seedPlan(pg, futurePlan());
      const h = makeDeps(pg, db, { consent });
      const r = await runCreate(h.deps, PLAN_ID);
      expect(r.state).toBe('failed');
      expect(r.error).toMatch(/consent/);
      noPlatformCalls(h);
    }
  });

  test('consent is asked about the plan that is being created', async () => {
    await seedPlan(pg, futurePlan());
    const seen: string[] = [];
    const h = makeDeps(pg, db, { consent: async (p) => { seen.push(p.id); return { ok: true }; } });
    await runCreate(h.deps, PLAN_ID);
    expect(new Set(seen)).toEqual(new Set([PLAN_ID]));
  });

  test('a plan nobody approved, or one the creator approved themselves, is refused', async () => {
    await seedPlan(pg, futurePlan(), { approved_by: null });
    let h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/never approved/);
    noPlatformCalls(h);
    await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX);
    await seedPlan(pg, futurePlan(), { approved_by: CREATOR });
    h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/own plan/);
    noPlatformCalls(h);
  });

  test('a plan that is not approved (a draft) is not touched', async () => {
    await seedPlan(pg, futurePlan(), { status: 'draft', approved_by: APPROVER });
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/not approved/);
    noPlatformCalls(h);
  });

  test('an end date in the past is refused', async () => {
    await seedPlan(pg, futurePlan({ schedule: { start_at: '2020-01-01T00:00:00Z', end_at: '2020-01-03T00:00:00Z' } }));
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/end date/);
    noPlatformCalls(h);
  });
});

describe('failure and recovery', () => {
  test('a create that times out after the object was made is looked up by name and finished without duplicates', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'create', after: 1, kind: 'unknown', landed: true }] } });
    expect(await runCreate(h.deps, PLAN_ID)).toEqual({ state: 'done' });
    expect(h.adapter.callCount('find_by_name')).toBe(1);
    expect(h.adapter.snapshot()).toHaveLength(4); // no duplicate campaign, group, ad or creative
    expect((await status()).status).toBe('created_paused');
  });

  test('an unknown result whose object never landed is retried once after the lookup finds nothing', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'create', after: 0, kind: 'unknown', landed: false }] } });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
    expect(h.adapter.snapshot()).toHaveLength(4);
  });

  test('a permanent failure after one object: plan failed, the ref row exists, the object is paused', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'create', after: 1, kind: 'permanent' }] } });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect((await pg.query<any>('SELECT * FROM ad_platform_refs WHERE plan_id = $1', [PLAN_ID])).rows).toHaveLength(1);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect((await status()).status).toBe('failed');
    expect(h.adapter.callCount('find_by_name')).toBe(0); // a permanent answer is not an unknown one
  });

  test('a rate limit leaves the plan in creating and asks for a retry later', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'resolve', kind: 'rate', retryAfterS: 120 }] } });
    expect(await runCreate(h.deps, PLAN_ID)).toMatchObject({ state: 'retry', retry_after_s: 120 });
    expect((await status()).status).toBe('creating');
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done'); // the retry finds the plan in creating and completes
  });

  test('an auth error marks the account needs_auth', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'resolve', kind: 'auth' }] } });
    await runCreate(h.deps, PLAN_ID);
    expect((await pg.query<any>('SELECT status FROM ad_accounts')).rows[0].status).toBe('needs_auth');
  });

  test('the daily call budget stops the guard with a rate error', async () => {
    await seedPlan(pg, futurePlan());
    await setFlags(pg, { 'ops_daily:meta_ads': '1' });
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('retry');
    expect(h.adapter.calls).toHaveLength(1); // resolve used the one allowed call
  });

  test('a read-back that differs from the plan fails the plan and leaves the objects paused', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    h.adapter.distortReadBack = (s) => ({ ...s, rules: [...s.rules, { mode: 'include', platform_id: 'fake:country:everywhere', platform_type: 'fake_country' }] });
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.error).toMatch(/read-back does not match/);
    expect(r.error).toMatch(/unexpected/);
    expect((await status()).status).toBe('failed');
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });

  test('a read-back that shows an ACTIVE object fails the plan', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    h.adapter.distortReadBack = (s) => ({ ...s, statuses: s.statuses.map((x, i) => (i === 0 ? { ...x, status: 'active' as const } : x)) });
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/not paused/);
  });

  test('an error message never carries a credential', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    h.adapter.resolve = async () => { throw new Error('failed with access_token=' + 'Z'.repeat(30)); };
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.error).not.toContain('ZZZZZZZZ');
  });
});
