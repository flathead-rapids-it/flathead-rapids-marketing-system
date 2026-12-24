// Fixes from the ads code review (F2). Each test names its finding. All mocked: PGlite and the fake adapter, no network.
import type { PGlite } from '@electric-sql/pglite';
import { AdsError, FakeAdsAdapter } from '@frys/ads-core';
import { killAll, pausePlanRefs, toAccount } from '../../src/core/killswitch-logic';
import type { QTx } from '../../src/core/repo';
import { runCreate } from '../../src/executor/create';
import { SYSTEM } from '../../src/executor/deps';
import { requestGoLive, runGoLive } from '../../src/executor/golive';
import { timedFetch } from '../../src/executor/http';
import { loadPlan, planHash } from '../../src/executor/plans';
import { approvePlan } from '../../src/executor/state';
import { checkAccountTruth } from '../../src/executor/truth';
import { planSpendCents } from '../../src/core/spend';
import { ACCOUNT_ID, ALL_ON_SANDBOX, APPROVER, CREATOR, LIVE_USER, PLAN_ID, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, type Harness } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); });

const SHORT = PLAN_ID.replace(/-/g, '').slice(0, 8);
const planRow = async () => (await pg.query<any>('SELECT status, last_error FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0];
const account = async () => toAccount((await pg.query<any>('SELECT * FROM ad_accounts WHERE id = $1', [ACCOUNT_ID])).rows[0]);
const noteDetail = async (action: string) => (await pg.query<any>("SELECT detail FROM ad_audit WHERE action = $1 AND phase = 'note' ORDER BY at DESC LIMIT 1", [action])).rows[0]?.detail;
const req = () => ({ plan_id: PLAN_ID, user: { id: LIVE_USER }, typed_short_id: SHORT });
const allPaused = (h: Harness) => h.adapter.snapshot().every((o) => o.status === 'paused');

async function created(h: Harness): Promise<void> {
  await seedPlan(pg, futurePlan());
  expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
}
async function live(h: Harness): Promise<void> {
  await created(h);
  await requestGoLive(h.deps, h.queue, req());
  expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('done');
}

describe('B4 sandbox accounts', () => {
  test('a sandbox account on a platform with no real sandbox cannot be activated: no reserve, nothing active', async () => {
    const h = makeDeps(pg, db);
    (h.adapter.capabilities as { real_sandbox?: boolean }).real_sandbox = false; // like Meta
    await created(h);
    await requestGoLive(h.deps, h.queue, req());
    const r = await runGoLive(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(/no real sandbox/);
    expect(await planSpendCents(db, PLAN_ID)).toBe(0);
    expect(allPaused(h)).toBe(true);
  });
});

describe('B5 truth check and hand-made campaigns', () => {
  test('with ads off and no flag, a hand-made ACTIVE campaign is only reported; the flag pauses it', async () => {
    const h = makeDeps(pg, db);
    await setFlags(pg, { ads_enabled: 'false' });
    const id = h.adapter.addForeignActive('act_1', 'Summer sale (by hand)');
    const r = await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(r.findings).toEqual([{ kind: 'foreign_active', platform_id: id, name: 'Summer sale (by hand)', paused: false }]);
    expect(h.adapter.statusOf(id)).toBe('active');
    await setFlags(pg, { truth_pause_foreign: 'true' });
    await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(h.adapter.statusOf(id)).toBe('paused');
  });
});

describe('H1 failed create pauses what exists', () => {
  test('a read-back that shows ACTIVE objects pauses the plan refs before it fails, and says so', async () => {
    const h = makeDeps(pg, db);
    h.adapter.distortReadBack = (s) => ({ ...s, statuses: s.statuses.map((x) => ({ ...x, status: 'active' as const })) });
    await seedPlan(pg, futurePlan());
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).not.toMatch(/stay paused/);
    expect(h.adapter.callCount('pause')).toBe(1);
    expect((await noteDetail('create_failed')).paused_all).toBe(true);
    expect((await planRow()).status).toBe('failed');
  });
});

describe('H2 a go-live that fails after activation started', () => {
  const landedThenTimeout = (h: Harness) => {
    const real = h.adapter.activate.bind(h.adapter);
    h.adapter.activate = async (ad, ctx) => { await real(ad, ctx); throw new AdsError('unknown', 'timeout after send'); };
  };

  test('an activate that landed but threw: every object is paused again and the reserve is released', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    landedThenTimeout(h);
    await requestGoLive(h.deps, h.queue, req());
    expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('failed');
    expect(allPaused(h)).toBe(true);
    expect(await planSpendCents(db, PLAN_ID)).toBe(0);
  });

  test('when the pause cannot be confirmed the reserve is kept and the plan is failed, for the sweep to find', async () => {
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'pause', kind: 'permanent', repeat: true }] } });
    await created(h);
    landedThenTimeout(h);
    await requestGoLive(h.deps, h.queue, req());
    expect((await runGoLive(h.deps, PLAN_ID)).state).toBe('failed');
    expect(await planSpendCents(db, PLAN_ID)).toBeGreaterThan(0);
    expect((await planRow()).status).toBe('failed');
    expect((await noteDetail('go_live_failed')).reserve_kept).toBe(true);
    expect(h.adapter.snapshot().some((o) => o.status === 'active')).toBe(true); // the hourly check pauses these: the plan is not live
  });
});

describe('H3 creative checks', () => {
  const cases: Array<[string, { consent?: string; status?: string; stale?: string | null }, RegExp]> = [
    ['consent unknown', { consent: 'unknown' }, /consent is unknown/],
    ['consent blocked', { consent: 'blocked' }, /consent is blocked/],
    ['stale variant', { stale: 'media_changed' }, /out of date/],
    ['file checks not passed', { status: 'invalid' }, /file checks are invalid/],
  ];
  test.each(cases)('%s: nothing is created', async (_n, v, msg) => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan(), { variants: v });
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(msg);
    expect(h.adapter.calls).toEqual([]);
  });

  test('a variant that does not exist, or a creative table that cannot be read, refuses (fail closed)', async () => {
    const h = makeDeps(pg, db);
    await seedPlan(pg, futurePlan(), { variants: false });
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/does not exist/);
    const broken: QTx = { query: async (t, p) => { if (/creative_variants/.test(t)) throw new Error('no table'); return db.query(t, p); }, transaction: db.transaction.bind(db) };
    await pg.query("UPDATE ad_plans SET status = 'approved' WHERE id = $1", [PLAN_ID]);
    const h2 = makeDeps(pg, db, { db: broken });
    expect((await runCreate(h2.deps, PLAN_ID)).error).toMatch(/could not be checked/);
  });
});

describe('H4 one kill routine', () => {
  async function liveWithGoogle() {
    const h = makeDeps(pg, db);
    await live(h);
    return h;
  }

  test('killAll: a pauseAll that cannot list falls back to the known campaigns', async () => {
    const h = await liveWithGoogle();
    h.adapter.addFault({ op: 'list_active', kind: 'transient' });
    const rep = await killAll(h.deps, { actor: 'owner', actor_type: 'owner_cli' });
    expect(rep.accounts[0].ok).toBe(true);
    expect(h.adapter.callCount('pause')).toBe(1);
    expect(h.adapter.snapshot().filter((o) => o.type === 'campaign').every((o) => o.status === 'paused')).toBe(true); // the fallback pauses campaigns
  });

  test('killAll: an auth error marks the account needs_auth', async () => {
    const h = await liveWithGoogle();
    h.adapter.addFault({ op: 'list_active', kind: 'auth' });
    const rep = await killAll(h.deps, { actor: 'owner', actor_type: 'owner_cli' });
    expect(rep.all_ok).toBe(false);
    expect((await pg.query<any>('SELECT status FROM ad_accounts WHERE id = $1', [ACCOUNT_ID])).rows[0].status).toBe('needs_auth');
  });

  test('M6: killAll marks the refs of a killed plan paused', async () => {
    const h = await liveWithGoogle();
    await killAll(h.deps, { actor: 'owner', actor_type: 'owner_cli' });
    const states = (await pg.query<any>('SELECT DISTINCT state FROM ad_platform_refs')).rows.map((r) => r.state);
    expect(states).toEqual(['paused']);
  });
});

describe('H5 fetch timeout', () => {
  test('a call that never answers is cut off and is an unknown error', async () => {
    const hang = ((_u: string, init: { signal: AbortSignal }) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as unknown as typeof fetch;
    const e: any = await timedFetch(hang, 20)('https://example.org/x', {}).then(() => undefined, (x) => x);
    expect(e).toBeInstanceOf(AdsError);
    expect(e.kind).toBe('unknown');
  });
});

describe('M1 and M2 approval is bound to the plan', () => {
  test('M1: objective, international acknowledgement and name change the hash', () => {
    const p = futurePlan();
    const h = planHash(p);
    expect(planHash({ ...p, objective_type: p.objective_type === 'traffic' ? 'reach' : 'traffic' } as never)).not.toBe(h);
    expect(planHash({ ...p, owner_ack_international: true })).not.toBe(h);
    expect(planHash({ ...p, name: `${p.name} two` })).not.toBe(h);
  });

  test('M2: approving stores the hash; an edit after approval stops the create', async () => {
    await seedPlan(pg, futurePlan(), { status: 'pending_approval', approved_by: null });
    await approvePlan(db, PLAN_ID, { id: APPROVER }, { actor: APPROVER, actor_type: 'user' }, 1);
    const stored = (await pg.query<any>('SELECT approved_plan_hash FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0].approved_plan_hash;
    expect(stored).toBe(planHash((await loadPlan(db, PLAN_ID))!.plan));
    await pg.query("UPDATE ad_plans SET name = 'edited after approval' WHERE id = $1", [PLAN_ID]);
    const h = makeDeps(pg, db);
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.error).toMatch(/changed after it was approved/);
    expect(h.adapter.calls).toEqual([]);
  });

  test('M2: a plan with no stored hash is refused', async () => {
    await seedPlan(pg, futurePlan(), { hash: null });
    expect((await runCreate(makeDeps(pg, db).deps, PLAN_ID)).error).toMatch(/changed after it was approved/);
  });
});

describe('M4 truth check and go-live', () => {
  test('a plan that is live_requested is not paused by the hourly check', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    await pg.query("UPDATE ad_plans SET status = 'live_requested' WHERE id = $1", [PLAN_ID]);
    await checkAccountTruth(h.deps, await account(), SYSTEM);
    expect(h.adapter.snapshot().filter((o) => o.type !== 'creative').every((o) => o.status === 'active')).toBe(true);
  });

  test('after activation one unit is read again; nothing active there means the plan does not go live', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    h.adapter.distortReadBack = (s) => ({ ...s, statuses: s.statuses.map((x) => ({ ...x, status: 'paused' as const })) });
    await requestGoLive(h.deps, h.queue, req());
    const r = await runGoLive(h.deps, PLAN_ID);
    expect(r.error).toMatch(/no active object/);
    expect((await planRow()).status).toBe('failed');
    expect(allPaused(h)).toBe(true);
  });
});

describe('M5 refs are marked paused only when confirmed', () => {
  test('an adapter that skips refs gives ok=false and leaves the refs active', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    const lazy = Object.create(h.adapter);
    lazy.pause = async () => ({ paused: [], already_paused: 0, failed: [], foreign_paused: [] });
    const rep = await pausePlanRefs({ ...h.deps, adapters: { get: () => lazy } }, await account(), PLAN_ID, SYSTEM);
    expect(rep.ok).toBe(false);
    expect(rep.unconfirmed).toBeGreaterThan(0);
    const states = (await pg.query<any>('SELECT DISTINCT state FROM ad_platform_refs WHERE ref_type <> \'creative\'')).rows.map((r) => r.state);
    expect(states).toEqual(['active']);
  });

  test('a full pause marks them all paused', async () => {
    const h = makeDeps(pg, db);
    await live(h);
    const rep = await pausePlanRefs(h.deps, await account(), PLAN_ID, SYSTEM);
    expect(rep.ok).toBe(true);
    const states = (await pg.query<any>('SELECT DISTINCT state FROM ad_platform_refs')).rows.map((r) => r.state);
    expect(states).toEqual(['paused']);
  });
});

describe('M7 go-live record and state change are one transaction', () => {
  test('if the state change fails, no go-live record is left behind', async () => {
    const h = makeDeps(pg, db);
    await created(h);
    const racing: QTx = {
      query: db.query.bind(db),
      transaction: (fn) => db.transaction((tx) => fn({ query: (t, p) => (/^\s*UPDATE ad_plans SET status/.test(t) ? Promise.reject(new Error('lost the race')) : tx.query(t, p)) })),
    };
    await expect(requestGoLive({ db: racing }, h.queue, req())).rejects.toThrow('lost the race');
    expect((await pg.query<any>("SELECT 1 FROM ad_audit WHERE action = 'go_live'")).rows).toEqual([]);
    expect((await planRow()).status).toBe('created_paused');
  });
});

void CREATOR;
