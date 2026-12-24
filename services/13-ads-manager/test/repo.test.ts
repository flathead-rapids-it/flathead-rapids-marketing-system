// Runs the real ads migrations against in-memory Postgres (PGlite), then the thin repo functions on top.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { auditFinished, auditStarted, flagIsOn, getFlag, insertSpend, listPlatformRefs, monthTotalCents, recordPlatformRef, setFlag, type QTx } from '../src/core/repo';

const dir = join(__dirname, '..', 'src', 'db', 'migrations');
let pg: PGlite;
let db: QTx;

beforeAll(async () => {
  pg = new PGlite();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/CREATE (UNIQUE )?INDEX ASYNC/g, 'CREATE $1INDEX');
    await pg.exec(sql);
    await pg.exec(sql); // safe to run twice
  }
  db = {
    query: (t, p) => pg.query(t, p as any[]) as any,
    transaction: (fn) => pg.transaction((tx) => fn({ query: (t, p) => tx.query(t, p as any[]) as any })),
  };
});

const who = { actor: 'tester', actor_type: 'user' as const };

test('flags start off', async () => {
  expect(await getFlag(db, 'ads_enabled')).toBe('false');
  expect(await flagIsOn(db, 'ads_enabled')).toBe(false);
  expect(await flagIsOn(db, 'no_such_key')).toBe(false);
});

test('a flag write also writes its audit row with old and new value', async () => {
  await setFlag(db, 'ads_enabled', 'true', who);
  expect(await flagIsOn(db, 'ads_enabled')).toBe(true);
  const { rows } = await pg.query<any>("SELECT detail, actor_type FROM ad_audit WHERE action = 'flag_set'");
  expect(rows).toHaveLength(1);
  expect(rows[0].detail).toEqual({ key: 'ads_enabled', old: 'false', new: 'true' });
  expect(rows[0].actor_type).toBe('user');
});

test('audit writes a started row and a finished row with the same call_id', async () => {
  const call = { ...who, action: 'create_campaign', platform: 'meta_ads' };
  const id = await auditStarted(db, call);
  await auditFinished(db, id, call, 'ok');
  const { rows } = await pg.query<any>('SELECT phase, result FROM ad_audit WHERE call_id = $1 ORDER BY phase', [id]);
  expect(rows).toEqual([{ phase: 'finished', result: 'ok' }, { phase: 'started', result: null }]);
});

test('spend: sums the month, leaves sandbox rows out unless asked, refuses bad input', async () => {
  await insertSpend(db, { month: '2026-12', kind: 'reserve', cents: 1000 });
  await insertSpend(db, { month: '2026-12', kind: 'settle', cents: -400 });
  await insertSpend(db, { month: '2026-12', kind: 'reserve', cents: 5000, tag: 'sandbox' });
  expect(await monthTotalCents(db, '2026-12')).toBe(600);
  expect(await monthTotalCents(db, '2026-12', { includeSandbox: true })).toBe(5600);
  expect(await monthTotalCents(db, '2027-01')).toBe(0);
  await expect(insertSpend(db, { month: '2026-13', kind: 'reserve', cents: 1 })).rejects.toThrow(/month/);
  await expect(insertSpend(db, { month: '2026-12', kind: 'reserve', cents: 1.5 })).rejects.toThrow(/whole/);
});

test('platform refs: one row per sub-call, a repeat of the same platform id is ignored', async () => {
  const r = { plan_id: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f', platform: 'meta_ads', ref_type: 'campaign' as const, platform_id: '123' };
  await recordPlatformRef(db, r);
  await recordPlatformRef(db, r);
  expect(await listPlatformRefs(db, r.plan_id)).toHaveLength(1);
});
