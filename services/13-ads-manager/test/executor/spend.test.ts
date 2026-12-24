import type { PGlite } from '@electric-sql/pglite';
import { AdsError } from '@frys/ads-core';
import type { QTx } from '../../src/core/repo';
import { levelFor, monthOf, planSpendCents, readCaps, reserveSpend, settleSpend, type SpendInput } from '../../src/core/spend';
import { ACCOUNT_ID, PLAN_ID, openDb, resetDb, seedAccount, seedPlan, futurePlan, setFlags } from './harness';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg, { env: 'production', monthly: 10_000, daily: 2_000 }); await seedPlan(pg, futurePlan(), { status: 'live' }); });

const month = monthOf(new Date());
const input = (over: Partial<SpendInput> = {}): SpendInput => ({
  plan_id: PLAN_ID, account_id: ACCOUNT_ID, env: 'production', month, worst_case_cents: 1_000, max_total_cents: 1_500, flight_days: 2,
  account_monthly_cap_cents: 10_000, account_daily_cap_cents: 2_000, ...over,
});
const refused = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(() => undefined, (x) => x);
  expect(e).toBeInstanceOf(AdsError);
  expect((e as AdsError).code).toBe(code);
};

test('a production reserve is refused while the global monthly cap is 0 (the starting value)', async () => {
  await refused(reserveSpend(db, input()), 'global_monthly_cap');
  expect(await planSpendCents(db, PLAN_ID)).toBe(0);
});

test('a reserve under every cap is written once, and a replay writes nothing more', async () => {
  await setFlags(pg, { monthly_cap_cents: '5000' });
  expect(await reserveSpend(db, input())).toEqual({ reserved_cents: 1_000, already_reserved: false });
  expect(await reserveSpend(db, input())).toEqual({ reserved_cents: 1_000, already_reserved: true });
  expect(await planSpendCents(db, PLAN_ID)).toBe(1_000);
});

test('each cap refuses on its own: plan, account month, account day, global month', async () => {
  await setFlags(pg, { monthly_cap_cents: '5000' });
  await refused(reserveSpend(db, input({ worst_case_cents: 1_600 })), 'plan_cap');
  await refused(reserveSpend(db, input({ account_monthly_cap_cents: 900 })), 'account_monthly_cap');
  await refused(reserveSpend(db, input({ account_monthly_cap_cents: null })), 'account_monthly_cap');
  await refused(reserveSpend(db, input({ account_daily_cap_cents: 400 })), 'account_daily_cap');
  await setFlags(pg, { monthly_cap_cents: '900' });
  await refused(reserveSpend(db, input()), 'global_monthly_cap');
  expect(await planSpendCents(db, PLAN_ID)).toBe(0);
});

test('two reserves at once: only one fits under the cap', async () => {
  await setFlags(pg, { monthly_cap_cents: '1500' });
  const other = futurePlan({ id: '4a2a9c1e-5b7d-4e8a-9c0b-1d2e3f4a5b6d' });
  await seedPlan(pg, other, { status: 'live' });
  const results = await Promise.allSettled([reserveSpend(db, input()), reserveSpend(db, input({ plan_id: other.id }))]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
});

test('a sandbox reserve ignores the global cap and is tagged sandbox', async () => {
  await resetDb(pg);
  await seedAccount(pg, { env: 'sandbox' });
  await seedPlan(pg, futurePlan(), { status: 'live' });
  await reserveSpend(db, input({ env: 'sandbox', account_monthly_cap_cents: null, account_daily_cap_cents: null }));
  const { rows } = await pg.query<any>('SELECT tag FROM ad_spend');
  expect(rows).toEqual([{ tag: 'sandbox' }]);
});

test('settle makes the plan net equal the actual spend; actual 0 releases the whole reserve', async () => {
  await setFlags(pg, { monthly_cap_cents: '5000' });
  await reserveSpend(db, input());
  expect(await settleSpend(db, { plan_id: PLAN_ID, account_id: ACCOUNT_ID, env: 'production', month, actual_cents: 400 })).toEqual({ delta_cents: -600 });
  expect(await planSpendCents(db, PLAN_ID)).toBe(400);
  await settleSpend(db, { plan_id: PLAN_ID, account_id: ACCOUNT_ID, env: 'production', month, actual_cents: 0 });
  expect(await planSpendCents(db, PLAN_ID)).toBe(0);
  await expect(settleSpend(db, { plan_id: PLAN_ID, account_id: ACCOUNT_ID, env: 'production', month, actual_cents: -1 })).rejects.toThrow(/whole number/);
});

test('cap levels: warn from 80%, stop only when the cap is passed, a cap of 0 stops any spend', async () => {
  expect(levelFor(79, 100)).toBe('ok');
  expect(levelFor(80, 100)).toBe('warn');
  expect(levelFor(100, 100)).toBe('warn');
  expect(levelFor(101, 100)).toBe('stop');
  expect(levelFor(0, 0)).toBe('ok');
  expect(levelFor(1, 0)).toBe('stop');
});

test('readCaps reports global, account and plan levels', async () => {
  await setFlags(pg, { monthly_cap_cents: '1000' });
  await reserveSpend(db, input({ worst_case_cents: 900, max_total_cents: 900 }));
  const r = await readCaps(db, month);
  expect(r.find((x) => x.scope === 'global')).toMatchObject({ used_cents: 900, cap_cents: 1000, level: 'warn' });
  expect(r.find((x) => x.scope === 'account')).toMatchObject({ used_cents: 900, cap_cents: 10_000, level: 'ok' });
  expect(r.find((x) => x.scope === 'plan')).toMatchObject({ used_cents: 900, cap_cents: 1_500, level: 'ok' });
});
