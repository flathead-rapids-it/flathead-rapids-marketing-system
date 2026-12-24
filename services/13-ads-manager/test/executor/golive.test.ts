import type { PGlite } from '@electric-sql/pglite';
import { FakeAdsAdapter } from '@frys/ads-core';
import { sampleGeo } from '@frys/ads-core/testkit';
import type { QTx } from '../../src/core/repo';
import { planSpendCents } from '../../src/core/spend';
import { runCreate } from '../../src/executor/create';
import { onPlanEdited, requestGoLive, runGoLive } from '../../src/executor/golive';
import { enqueueJob, handleSqs, runJob, runScheduled } from '../../src/executor/jobs';
import { loadPlan, planHash } from '../../src/executor/plans';
import { approvePlan, canMove, submitForApproval, transition } from '../../src/executor/state';
import { ALL_ON_SANDBOX, APPROVER, CREATOR, LIVE_USER, PLAN_ID, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, type Harness } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); });

const status = async () => (await pg.query<any>('SELECT status, last_error, went_live_by FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0];
const SHORT = PLAN_ID.replace(/-/g, '').slice(0, 8);
const req = (over = {}) => ({ plan_id: PLAN_ID, user: { id: LIVE_USER }, typed_short_id: SHORT, ...over });
const refused = async (p: Promise<unknown>, code: string) => {
  const e: any = await p.then(() => undefined, (x) => x);
  expect(e?.code).toBe(code);
};

async function created(h: Harness, plan = futurePlan()) {
  await seedPlan(pg, plan);
  expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
}
/** The uploaded creative is never activated: nothing attaches it to an ad here. */
const allStatuses = (h: Harness) => h.adapter.snapshot().filter((o) => o.type !== 'creative').map((o) => o.status);

describe('state machine', () => {
  test('draft to approved needs a different user; the approver sees the version they approve', async () => {
    await seedPlan(pg, futurePlan(), { status: 'draft', approved_by: null });
    const who = { actor: CREATOR, actor_type: 'user' as const };
    await submitForApproval(db, PLAN_ID, who);
    await refused(approvePlan(db, PLAN_ID, { id: CREATOR }, who, 1), 'self_approval');
    await refused(approvePlan(db, PLAN_ID, { id: APPROVER }, who, 7), 'stale_version');
    await approvePlan(db, PLAN_ID, { id: APPROVER }, who, 1);
    expect((await status()).status).toBe('approved');
    await refused(approvePlan(db, PLAN_ID, { id: APPROVER }, who, 1), 'wrong_state');
  });

  test('moves outside the table are refused, and a stale move changes nothing', async () => {
    expect(canMove('draft', 'live')).toBe(false);
    expect(canMove('approved', 'live')).toBe(false);
    expect(canMove('created_paused', 'live_requested')).toBe(true);
    await seedPlan(pg, futurePlan(), { status: 'approved' });
    await refused(transition(db, PLAN_ID, 'approved', 'live'), 'bad_transition');
    expect(await transition(db, PLAN_ID, 'draft', 'pending_approval')).toBe(false);
    expect((await status()).status).toBe('approved');
  });
});

describe('go-live request', () => {
  test('the creator cannot press Go live; a wrong id and a wrong state are refused', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await refused(requestGoLive(h.deps, h.queue, req({ user: { id: CREATOR } })), 'self_go_live');
    await refused(requestGoLive(h.deps, h.queue, req({ typed_short_id: 'deadbeef' })), 'short_id');
    expect((await status()).status).toBe('created_paused');
    expect(h.sent).toHaveLength(0);
  });

  test('another user with the right id writes the record, moves the plan and queues one job', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    const r = await requestGoLive(h.deps, h.queue, req());
    expect((await status())).toMatchObject({ status: 'live_requested', went_live_by: LIVE_USER });
    expect(h.sent).toEqual([{ job_id: r.job_id, group_id: 'ads', dedup_id: expect.any(String) }]);
    const rec = (await pg.query<any>("SELECT actor, detail FROM ad_audit WHERE action = 'go_live'")).rows[0];
    expect(rec.actor).toBe(LIVE_USER);
    expect(rec.detail.plan_hash).toMatch(/^[0-9a-f]{64}$/);
    await refused(requestGoLive(h.deps, h.queue, req()), 'wrong_state');
  });
});

describe('activation', () => {
  test('happy path: objects become active, the worst case is reserved, plan is live', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    expect(await runGoLive(h.deps, PLAN_ID)).toEqual({ state: 'done' });
    expect(allStatuses(h).every((s) => s === 'active')).toBe(true);
    expect((await status()).status).toBe('live');
    expect(await planSpendCents(db, PLAN_ID)).toBe(1_000);
    expect((await pg.query<any>("SELECT state FROM ad_platform_refs WHERE plan_id = $1 AND ref_type <> 'creative'", [PLAN_ID])).rows.every((r: any) => r.state === 'active')).toBe(true);
  });

  test('live_allowed off: nothing is activated and no money is reserved', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    await setFlags(pg, { live_allowed: 'false' });
    const r = await runGoLive(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(allStatuses(h).every((s) => s === 'paused')).toBe(true);
    expect(h.adapter.callCount('activate')).toBe(0);
    expect(await planSpendCents(db, PLAN_ID)).toBe(0);
    expect((await status()).status).toBe('created_paused');
  });

  test('ADS_LIVE_ALLOWED environment off: same', async () => {
    const h = makeDeps(pg, db, { env: { ADS_ENABLED: 'true', ADS_LIVE_ALLOWED: 'false' } });
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('failed');
    expect(h.adapter.callCount('activate')).toBe(0);
  });

  test('a plan edited after the go-live record is refused: the record is void', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    await pg.query("UPDATE ad_plans SET budget = '{\"kind\":\"daily\",\"amount_cents\":700}'::jsonb WHERE id = $1", [PLAN_ID]);
    expect((await runGoLive(h.deps, PLAN_ID)).error).toMatch(/changed after it was approved/); // M2 stops it first
    await pg.query('UPDATE ad_plans SET approved_plan_hash = $2 WHERE id = $1', [PLAN_ID, planHash((await loadPlan(db, PLAN_ID))!.plan)]); // approved again, no new go-live record
    await pg.query("UPDATE ad_plans SET status = 'live_requested' WHERE id = $1", [PLAN_ID]); // the first refusal put it back
    const r = await runGoLive(h.deps, PLAN_ID);
    expect(r.error).toMatch(/changed after the go-live record/);
    expect(h.adapter.callCount('activate')).toBe(0);
  });

  test('no go-live record, or a record from the creator, is refused', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await transition(db, PLAN_ID, 'created_paused', 'live_requested', { went_live_by: LIVE_USER });
    expect((await runGoLive(h.deps, PLAN_ID)).error).toMatch(/no go-live record/);
    expect(h.adapter.callCount('activate')).toBe(0);
  });

  test('the platform storing something else than the plan stops activation', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    h.adapter.distortReadBack = (s) => ({ ...s, rules: [] });
    expect((await runGoLive(h.deps, PLAN_ID)).error).toMatch(/does not match/);
    expect(h.adapter.callCount('activate')).toBe(0);
  });

  test('a production plan with the global cap at 0 is refused at go-live; creating it paused was fine', async () => {
    await resetDb(pg);
    await seedAccount(pg, { env: 'production', monthly: 10_000, daily: 5_000 });
    await setFlags(pg, { ads_enabled: 'true', 'enabled:meta_ads': 'true', live_allowed: 'true', test_run: 'false' });
    const h = makeDeps(pg, db);
    await created(h, futurePlan({ account: { platform_account_id: 'act_1', env: 'production' } }));
    await requestGoLive(h.deps, h.queue, req());
    const r = await runGoLive(h.deps, PLAN_ID);
    expect(r.error).toMatch(/global monthly cap/);
    expect(allStatuses(h).every((s) => s === 'paused')).toBe(true);
    expect((await status()).status).toBe('created_paused');
    await setFlags(pg, { monthly_cap_cents: '2000' });
    await requestGoLive(h.deps, h.queue, req());
    expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('done');
  });

  test('a failure half way: the unit already active is paused again, the reserve is released, plan failed', async () => {
    const geo = sampleGeo([
      { id: 'r1', mode: 'include', kind: 'radius', label: 'A', radius: { lat: 48.19, lng: -114.31, distance: 10, unit: 'mi' } },
      { id: 'r2', mode: 'include', kind: 'radius', label: 'B', radius: { lat: 48.3, lng: -114.1, distance: 10, unit: 'mi' } },
    ]);
    const h = makeDeps(pg, db, { adapter: { capabilities: { radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: true } }, faults: [{ op: 'activate', after: 1, kind: 'permanent' }] } });
    await created(h, futurePlan({ geo }));
    expect(h.adapter.snapshot().filter((o) => o.type === 'campaign')).toHaveLength(2);
    await requestGoLive(h.deps, h.queue, req());
    expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('failed');
    expect(allStatuses(h).every((s) => s === 'paused')).toBe(true);
    expect(await planSpendCents(db, PLAN_ID)).toBe(0);
    expect((await status()).status).toBe('failed');
  });

  test('activate is guarded: ads switched off between read-back and activation stops it', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    // Guard reads of the platform flag: resolve, find_by_name, read_back, activate. Switch ads off during read_back.
    let reads = 0;
    const wrapped = makeDeps(pg, db, {
      db: {
        query: async (t, p) => {
          if (t.includes('FROM ad_flags') && (p as unknown[])?.[0] === 'enabled:meta_ads' && ++reads === 3) await pg.query("UPDATE ad_flags SET value = 'false' WHERE key = 'ads_enabled'");
          return db.query(t, p);
        },
        transaction: (fn) => db.transaction(fn),
      },
    });
    (wrapped.deps as any).adapters = h.deps.adapters;
    expect((await runGoLive(wrapped.deps, PLAN_ID)).state).toBe('failed');
    expect(h.adapter.callCount('activate')).toBe(0);
    expect(allStatuses(h).every((s) => s === 'paused')).toBe(true);
    expect(await planSpendCents(db, PLAN_ID)).toBe(0);
  });

  test('editing a live plan pauses it at once', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    await runGoLive(h.deps, PLAN_ID);
    const rep = await onPlanEdited(h.deps, PLAN_ID, { actor: LIVE_USER, actor_type: 'user' });
    expect(rep?.ok).toBe(true);
    expect(allStatuses(h).every((s) => s === 'paused')).toBe(true);
    expect((await status()).status).toBe('paused');
    expect(await onPlanEdited(h.deps, PLAN_ID, { actor: LIVE_USER, actor_type: 'user' })).toBeNull();
  });

  test('going live again after a pause needs a new record', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    await runGoLive(h.deps, PLAN_ID);
    await onPlanEdited(h.deps, PLAN_ID, { actor: LIVE_USER, actor_type: 'user' });
    expect(await transition(db, PLAN_ID, 'paused', 'live_requested')).toBe(true);
    expect((await runGoLive(h.deps, PLAN_ID)).error).toMatch(/already used/); // the old record cannot be reused
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });
});

describe('jobs', () => {
  test('a job runs once; the same message twice does nothing the second time', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan());
    const j = await enqueueJob(db, h.queue, { plan_id: PLAN_ID, job_type: 'create', idempotency_key: 'create:1' });
    expect((await enqueueJob(db, h.queue, { plan_id: PLAN_ID, job_type: 'create', idempotency_key: 'create:1' })).id).toBe(j.id);
    expect(await handleSqs(h.deps, { Records: [{ body: JSON.stringify({ job_id: j.id }) }, { body: JSON.stringify({ job_id: j.id }) }, { body: 'nonsense' }] })).toEqual([
      { job_id: j.id, state: 'done' }, { job_id: j.id, state: 'skipped' }, { job_id: '?', state: 'bad_message' },
    ]);
    expect(h.adapter.snapshot()).toHaveLength(4);
  });

  test('a rate-limited job is retried by the hourly sweep once it is due', async () => {
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'resolve', kind: 'rate', retryAfterS: 1 }] } });
    await seedPlan(pg, futurePlan());
    const j = await enqueueJob(db, h.queue, { plan_id: PLAN_ID, job_type: 'create', idempotency_key: 'create:2' });
    expect((await runJob(h.deps, j.id)).state).toBe('retry');
    await pg.query("UPDATE ad_jobs SET next_run_at = NOW() - INTERVAL '1 minute'");
    const rep = await runScheduled(h.deps, h.queue);
    expect(rep.retried).toBe(1);
    expect((await pg.query<any>('SELECT state FROM ad_jobs')).rows[0].state).toBe('done');
  });

  test('a job stuck in running is reset by the sweep', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan());
    const j = await enqueueJob(db, h.queue, { plan_id: PLAN_ID, job_type: 'create', idempotency_key: 'create:3' });
    await pg.query("UPDATE ad_jobs SET state = 'running', updated_at = NOW() - INTERVAL '2 hours' WHERE id = $1", [j.id]);
    const rep = await runScheduled(h.deps, h.queue);
    expect(rep.reset_stuck).toBe(1);
    expect(rep.retried).toBe(1);
  });

  test('a queue that fails to send leaves the job queued for the sweep', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan());
    const j = await enqueueJob(db, { send: async () => { throw new Error('sqs down'); } }, { plan_id: PLAN_ID, job_type: 'create', idempotency_key: 'create:4' });
    expect(j.send_failed).toBe(true);
    await pg.query("UPDATE ad_jobs SET created_at = NOW() - INTERVAL '1 hour'");
    expect((await runScheduled(h.deps, h.queue)).resent).toBe(1);
  });

  test('the fake is the only adapter used here', () => {
    expect(new FakeAdsAdapter().platform).toBe('meta_ads');
  });
});
