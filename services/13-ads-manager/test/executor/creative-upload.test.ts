// Slice U2: creative upload inside the create job. Fake platform, PGlite, no network, nothing real.
import type { PGlite } from '@electric-sql/pglite';
import { samplePlan } from '@frys/ads-core/testkit';
import type { QTx } from '../../src/core/repo';
import { runCreate } from '../../src/executor/create';
import { ALL_ON_SANDBOX, FILE_BYTES, PLAN_ID, VARIANT_ID, futurePlan, makeDeps, openDb, resetDb, seedAccount, seedPlan, setFlags, type Harness } from './harness';

const VARIANT_2 = '55555555-5555-4555-8555-555555555555';

let pg: PGlite;
let db: QTx;
beforeAll(async () => { ({ pg, db } = await openDb()); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => { await resetDb(pg); await seedAccount(pg); await setFlags(pg, ALL_ON_SANDBOX); });

const status = async () => (await pg.query<any>('SELECT status, last_error FROM ad_plans WHERE id = $1', [PLAN_ID])).rows[0];
const creativeRefs = async () => (await pg.query<any>("SELECT * FROM ad_platform_refs WHERE plan_id = $1 AND ref_type = 'creative'", [PLAN_ID])).rows;
const creatives = (h: Harness) => h.adapter.snapshot().filter((o) => o.type === 'creative');
const uploadCalls = (h: Harness) => h.adapter.calls.filter((c) => c.op === 'upload_creative').length;
const twoVariants = () => futurePlan({ creative: { ...samplePlan().creative, asset_variant_ids: [VARIANT_ID, VARIANT_2] } });
/** A database handle that runs `hook(text, how many times this text was seen)` before every statement. */
const spy = (needle: string, hook: (n: number) => void | Promise<void>): QTx => {
  let n = 0;
  return { query: async (t, p) => { if (t.includes(needle)) await hook(++n); return db.query(t, p); }, transaction: (fn) => db.transaction(fn) };
};

test('each variant file is uploaded, its refs and audit rows are written, and it is read back paused', async () => {
  await seedPlan(pg, twoVariants());
  const h = makeDeps(pg, db);
  expect(await runCreate(h.deps, PLAN_ID)).toEqual({ state: 'done' });
  expect(creatives(h)).toHaveLength(2);
  expect(creatives(h).every((o) => o.status === 'paused')).toBe(true);
  expect(h.reads).toHaveLength(2);
  expect(h.reads[0]).toMatch(/^creatives\//);
  const refs = await creativeRefs();
  expect(refs).toHaveLength(2);
  expect(refs.every((r: any) => r.state === 'paused' && /^cr[0-9a-f]{10}$/.test(r.unit_key))).toBe(true);
  expect(h.adapter.callCount('read_back_creative')).toBe(2);
  // started and finished audit rows for every platform call, upload and read back included
  const { rows } = await pg.query<any>("SELECT action, phase FROM ad_audit WHERE action IN ('call:upload_creative', 'call:read_back_creative')");
  expect(rows.filter((r: any) => r.action === 'call:upload_creative' && r.phase === 'started')).toHaveLength(2);
  expect(rows.filter((r: any) => r.action === 'call:upload_creative' && r.phase === 'finished')).toHaveLength(2);
  expect(rows.filter((r: any) => r.action === 'call:read_back_creative' && r.phase === 'finished')).toHaveLength(2);
  const notes = (await pg.query<any>("SELECT detail FROM ad_audit WHERE action = 'creative_uploaded' ORDER BY at")).rows;
  expect(notes).toHaveLength(2);
  expect(notes[0].detail).toMatchObject({ creative: VARIANT_ID, newly_created: true, cost_cents: 0 });
  expect((await pg.query<any>("SELECT detail FROM ad_audit WHERE action = 'created_paused'")).rows[0].detail.creatives).toBe(2);
  expect((await status()).status).toBe('created_paused');
});

describe('retry is idempotent', () => {
  test('the whole job run again makes no second creative, no second ref row and no second note per object', async () => {
    await seedPlan(pg, twoVariants());
    const h = makeDeps(pg, db);
    await runCreate(h.deps, PLAN_ID);
    await pg.query("UPDATE ad_plans SET status = 'creating' WHERE id = $1", [PLAN_ID]);
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
    expect(creatives(h)).toHaveLength(2);
    expect(await creativeRefs()).toHaveLength(2);
    expect(h.adapter.snapshot()).toHaveLength(5);
  });

  test('an upload whose answer was lost but landed: the retry finds it by name, records its ref and makes no duplicate', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'upload_creative', kind: 'unknown', landed: true }] } });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect(creatives(h)).toHaveLength(1);
    expect(creatives(h)[0]!.status).toBe('paused');
    await pg.query("UPDATE ad_plans SET status = 'creating' WHERE id = $1", [PLAN_ID]);
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
    expect(creatives(h)).toHaveLength(1);
    const refs = await creativeRefs();
    expect(refs).toHaveLength(1);
    expect(refs[0].platform_id).toBe(creatives(h)[0]!.id);
  });
});

describe('the ads flags are checked before EVERY platform call, uploads included', () => {
  test('a flag turned off after the first upload stops the second: one object, no second call, plan not left active', async () => {
    await seedPlan(pg, twoVariants());
    // The 4th read of the variant rows is the second variant's upload step (2 checks first, then one read per upload).
    const h = makeDeps(pg, spy('v.slot_id', async (n) => { if (n === 4) await setFlags(pg, { 'enabled:meta_ads': 'false' }); }));
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect(uploadCalls(h)).toBe(1);
    expect(creatives(h)).toHaveLength(1);
    expect(await creativeRefs()).toHaveLength(1);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect((await status()).last_error).toMatch(/flag is off/);
  });

  test('ads_enabled off before the upload step: no upload call at all', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, spy('v.slot_id', async (n) => { if (n === 2) await setFlags(pg, { ads_enabled: 'false' }); }));
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect(uploadCalls(h)).toBe(0);
    expect(creatives(h)).toHaveLength(0);
  });
});

describe('consent and variant checks refuse, and consent is refuse-by-default', () => {
  test('consent refused by the consent check: nothing is called', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { consent: async () => ({ ok: false, reason: 'no' }) });
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/consent/);
    expect(h.adapter.calls).toEqual([]);
  });

  test('consent that was clear at approval but changed to blocked before the upload: no upload call, objects paused', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, spy('v.stale_reason', async (n) => { if (n === 2) await pg.query("UPDATE creative_masters SET consent_state = 'blocked'"); }));
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(/consent is blocked/);
    expect(uploadCalls(h)).toBe(0);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });

  test('the consent check asked again right before the upload says no: no upload call', async () => {
    await seedPlan(pg, futurePlan());
    let n = 0;
    const h = makeDeps(pg, db, { consent: async () => ({ ok: ++n < 2 }) });
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(/consent/);
    expect(uploadCalls(h)).toBe(0);
  });

  test('a consent check that throws is not a yes', async () => {
    await seedPlan(pg, futurePlan());
    let n = 0;
    const h = makeDeps(pg, db, { consent: async () => { if (++n > 1) throw new Error('down'); return { ok: true }; } });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect(uploadCalls(h)).toBe(0);
  });

  test('a variant that is not valid for this plan is refused BEFORE the first platform call (slot the plan does not use)', async () => {
    await seedPlan(pg, futurePlan());
    await pg.query("UPDATE creative_variants SET slot_id = 'other.slot.image'");
    const h = makeDeps(pg, db);
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.error).toMatch(/not used by this plan/);
    expect(h.adapter.calls).toEqual([]);
  });

  test('a storage key outside creatives/ is refused before any platform call', async () => {
    await seedPlan(pg, futurePlan());
    await pg.query("UPDATE creative_variants SET storage_key = 'private/x.jpg'");
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/creatives\//);
    expect(h.adapter.calls).toEqual([]);
    expect(h.reads).toEqual([]);
  });

  test('a file type the platforms do not take is refused before any platform call', async () => {
    await seedPlan(pg, futurePlan());
    await pg.query("UPDATE creative_variants SET storage_key = 'creatives/a/b.exe'");
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/file type/);
    expect(h.adapter.calls).toEqual([]);
  });

  test('a variant that went stale after approval is refused at upload time', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, spy('v.stale_reason', async (n) => { if (n === 2) await pg.query("UPDATE creative_variants SET stale_reason = 'media_changed'"); }));
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/out of date/);
    expect(uploadCalls(h)).toBe(0);
  });

  test('a variant that is only valid_unverified is never uploaded', async () => {
    await seedPlan(pg, futurePlan(), { variants: { status: 'valid_unverified' } });
    const h = makeDeps(pg, db);
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect(h.adapter.calls).toEqual([]);
  });

  test('without file access wired the executor refuses a plan with variants before any platform call', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { creativeIo: null });
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/creativeIo/);
    expect(h.adapter.calls).toEqual([]);
  });
});

describe('failure paths never leave an object active or untracked', () => {
  test('a read back that does not say paused fails the plan and every tracked object is paused again', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    const odd = Object.create(h.adapter);
    odd.readBackCreative = async (...a: unknown[]) => ({ ...(await h.adapter.readBackCreative!(...(a as [never, never]))), status: 'unknown' });
    h.deps.adapters = { get: () => odd };
    const r = await runCreate(h.deps, PLAN_ID);
    expect(r.state).toBe('failed');
    expect(r.error).toMatch(/not paused/);
    expect((await status()).status).toBe('failed');
    expect(await creativeRefs()).toHaveLength(1);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });

  test('a read back with another size than the file fails the plan', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    const odd = Object.create(h.adapter);
    odd.readBackCreative = async (...a: unknown[]) => ({ ...(await h.adapter.readBackCreative!(...(a as [never, never]))), size_bytes: FILE_BYTES + 1 });
    h.deps.adapters = { get: () => odd };
    expect((await runCreate(h.deps, PLAN_ID)).error).toMatch(/size/);
  });

  test('a permanent upload failure: plan failed, the campaign, group and ad refs stay tracked and paused', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'upload_creative', kind: 'permanent' }] } });
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('failed');
    expect((await pg.query<any>('SELECT * FROM ad_platform_refs WHERE plan_id = $1', [PLAN_ID])).rows).toHaveLength(3);
    expect(h.adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
    expect((await status()).status).toBe('failed');
  });

  test('a rate limit on the upload leaves the plan in creating for a later retry', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db, { adapter: { faults: [{ op: 'upload_creative', kind: 'rate', retryAfterS: 90 }] } });
    expect(await runCreate(h.deps, PLAN_ID)).toMatchObject({ state: 'retry', retry_after_s: 90 });
    expect((await status()).status).toBe('creating');
  });

  test('an adapter that cannot upload leaves the job as it was before this slice', async () => {
    await seedPlan(pg, futurePlan());
    const h = makeDeps(pg, db);
    const plain = Object.create(h.adapter);
    plain.uploadCreative = undefined;
    h.deps.adapters = { get: () => plain };
    expect((await runCreate(h.deps, PLAN_ID)).state).toBe('done');
    expect(creatives(h)).toHaveLength(0);
  });
});
