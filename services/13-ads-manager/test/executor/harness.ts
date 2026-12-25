// Test harness for the executor: real migrations on PGlite, the FakeAdsAdapter, no network, no secrets.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { FakeAdsAdapter, type AdPlan, type FakeOptions } from '@frys/ads-core';
import { sampleGeo, samplePlan } from '@frys/ads-core/testkit';
import type { AccountRow } from '../../src/core/killswitch-logic';
import type { QTx } from '../../src/core/repo';
import type { ExecutorDeps, JobQueue } from '../../src/executor/deps';
import { planHash } from '../../src/executor/plans';

export const CREATOR = '11111111-1111-4111-8111-111111111111';
export const APPROVER = '22222222-2222-4222-8222-222222222222';
export const LIVE_USER = '33333333-3333-4333-8333-333333333333';
export const ACCOUNT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
export const PLAN_ID = '3f2a9c1e-5b7d-4e8a-9c0b-1d2e3f4a5b6c';

const dir = join(__dirname, '..', '..', 'src', 'db', 'migrations');
// The Studio's creative tables: the executor reads them before it acts (review H3).
const studioCreatives = join(__dirname, '..', '..', '..', '06-asset-studio', 'src', 'db', 'migrations', '017_creatives.sql');

export async function openDb(): Promise<{ pg: PGlite; db: QTx }> {
  const pg = new PGlite();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(readFileSync(join(dir, f), 'utf8').replace(/CREATE (UNIQUE )?INDEX ASYNC/g, 'CREATE $1INDEX'));
  }
  await pg.exec(readFileSync(studioCreatives, 'utf8').replace(/CREATE (UNIQUE )?INDEX ASYNC/g, 'CREATE $1INDEX'));
  const db: QTx = {
    query: (t, p) => pg.query(t, p as any[]) as any,
    transaction: (fn) => pg.transaction((tx) => fn({ query: (t, p) => tx.query(t, p as any[]) as any })),
  };
  return { pg, db };
}

export async function resetDb(pg: PGlite): Promise<void> {
  await pg.exec('DELETE FROM ad_jobs; DELETE FROM ad_audit; DELETE FROM ad_spend; DELETE FROM ad_platform_refs; DELETE FROM ad_plans; DELETE FROM ad_accounts; DELETE FROM creative_variants; DELETE FROM creative_masters;');
  await pg.exec("DELETE FROM ad_flags WHERE key NOT IN ('ads_enabled', 'live_allowed', 'monthly_cap_cents'); UPDATE ad_flags SET value = 'false' WHERE key IN ('ads_enabled', 'live_allowed'); UPDATE ad_flags SET value = '0' WHERE key = 'monthly_cap_cents';");
}

export async function setFlags(pg: PGlite, flags: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(flags)) {
    await pg.query("INSERT INTO ad_flags (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [k, v]);
  }
}

/** Every switch on, sandbox lane. */
export const ALL_ON_SANDBOX = { ads_enabled: 'true', 'enabled:meta_ads': 'true', test_run: 'true', live_allowed: 'true', sandbox_monthly_cap_cents: '100000000' };

export async function seedAccount(pg: PGlite, over: Partial<{ id: string; platform: string; account: string; env: string; status: string; daily: number | null; monthly: number | null }> = {}): Promise<void> {
  await pg.query(
    `INSERT INTO ad_accounts (id, platform, platform_account_id, env, credential_ref, status, daily_cap_cents, monthly_cap_cents, created_by)
     VALUES ($1, $2, $3, $4, 'frys/ads/meta', $5, $6, $7, $8)`,
    [over.id ?? ACCOUNT_ID, over.platform ?? 'meta_ads', over.account ?? 'act_1', over.env ?? 'sandbox', over.status ?? 'active', over.daily ?? null, over.monthly === undefined ? ((over.env ?? 'sandbox') === 'sandbox' ? 100_000_000 : null) : over.monthly, CREATOR],
  );
}

/** Every seeded variant file is this many bytes; the fake storage returns exactly that. */
export const FILE_BYTES = 10;

const day = 86_400_000;
/** A plan whose dates are always in the future, whatever day the tests run. */
export function futurePlan(over: Partial<AdPlan> = {}): AdPlan {
  const now = Date.now(); // one reading: two readings a millisecond apart made a 2-day flight 3 days (flaky)
  const start = new Date(now + day).toISOString();
  const end = new Date(now + 3 * day).toISOString();
  const base = samplePlan();
  return samplePlan({ id: PLAN_ID, schedule: { start_at: start, end_at: end }, creative: { ...base.creative, asset_variant_ids: [VARIANT_ID] }, ...over });
}

export async function seedPlan(pg: PGlite, plan: AdPlan, o: { status?: string; approved_by?: string | null; created_by?: string; went_live_by?: string | null; account_id?: string; hash?: string | null; variants?: boolean | { consent?: string; status?: string; stale?: string | null } } = {}): Promise<void> {
  await pg.query(
    `INSERT INTO ad_plans (id, platform, channels, placements, account_id, name, status, objective_type, geo, special_ad_categories, owner_ack_international,
       approved_resolution_hash, schedule, budget, max_total_cents, creative, version, approved_by, went_live_by, created_by)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13::jsonb, $14::jsonb, $15, $16::jsonb, $17, $18, $19, $20)`,
    [plan.id, plan.platform, JSON.stringify(plan.channels), JSON.stringify(plan.placements ?? []), o.account_id ?? ACCOUNT_ID, plan.name, o.status ?? 'approved', plan.objective_type,
      JSON.stringify(plan.geo), JSON.stringify(plan.special_ad_categories), plan.owner_ack_international ?? false, plan.approved_resolution_hash ?? null,
      JSON.stringify(plan.schedule), JSON.stringify(plan.budget), plan.max_total_cents, JSON.stringify(plan.creative), plan.version,
      o.approved_by === undefined ? APPROVER : o.approved_by, o.went_live_by ?? null, o.created_by ?? CREATOR],
  );
  const approvedBy = o.approved_by === undefined ? APPROVER : o.approved_by;
  const hash = o.hash !== undefined ? o.hash : approvedBy ? planHash(plan) : null;
  await pg.query('UPDATE ad_plans SET approved_plan_hash = $2 WHERE id = $1', [plan.id, hash]);
  if (o.variants !== false) {
    const v = typeof o.variants === 'object' ? o.variants : {};
    for (const [i, vid] of plan.creative.asset_variant_ids.entries()) {
      const master = `${i.toString(16).padStart(8, '0')}-0000-4000-8000-00000000cafe`;
      await pg.query("INSERT INTO creative_masters (id, name, kind, source, consent_state, created_by) VALUES ($1, 'm', 'image', '{}'::jsonb, $2, 'test') ON CONFLICT (id) DO NOTHING", [master, v.consent ?? 'clear']);
      await pg.query(
        `INSERT INTO creative_variants (id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, stale_reason, storage_key, width, height, size_bytes, copy_used)
         VALUES ($1, $2, 1, 1, $6, '1', $3, $4, $5, $7, 1080, 1080, $8, '{"headline":"Hello"}'::jsonb) ON CONFLICT (id) DO NOTHING`,
        [vid, master, `h${i}`, v.status ?? 'valid', v.stale ?? null, `fake.${plan.channels[i % plan.channels.length]}.image`, `creatives/${master}/v1/s-1080x1080-abcd1234.jpg`, FILE_BYTES],
      );
    }
  }
}

export interface Harness {
  pg: PGlite;
  db: QTx;
  adapter: FakeAdsAdapter;
  deps: ExecutorDeps;
  sent: Array<{ job_id: string; dedup_id: string; group_id: string }>;
  queue: JobQueue;
  consentCalls: number;
  /** Storage keys read by the executor, in order. */
  reads: string[];
}

export function makeDeps(pg: PGlite, db: QTx, opts: { adapter?: FakeOptions; consent?: ExecutorDeps['consent']; db?: QTx; extraAdapters?: FakeAdsAdapter[]; env?: ExecutorDeps['env']; creativeIo?: ExecutorDeps['creativeIo'] | null } = {}): Harness {
  const adapter = new FakeAdsAdapter(opts.adapter);
  // The fake stands in for a platform WITH a real sandbox, unless a test says otherwise (review B4).
  (adapter.capabilities as { real_sandbox?: boolean }).real_sandbox ??= true;
  const all = [adapter, ...(opts.extraAdapters ?? [])];
  const sent: Harness['sent'] = [];
  const h: Harness = {
    pg, db, adapter, sent, consentCalls: 0, reads: [],
    queue: { send: async (m) => { sent.push(m); } },
    deps: undefined as never,
  };
  h.deps = {
    db: opts.db ?? db,
    adapters: { get: (p) => all.find((a) => a.platform === p) },
    credentials: async () => ({ token: 'test-credential-never-real' }),
    fetch: async () => { throw new Error('the executor tests must not use the network'); },
    now: () => new Date(),
    env: opts.env ?? { ADS_ENABLED: 'true', ADS_LIVE_ALLOWED: 'true' },
    ...(opts.creativeIo === null ? {} : { creativeIo: opts.creativeIo ?? {
      readObject: async (key) => { h.reads.push(key); return new Uint8Array(FILE_BYTES); },
      fetchBytes: async () => { throw new Error('the executor tests must not use the network'); },
    } }),
    consent: opts.consent ?? (async () => { h.consentCalls++; return { ok: true }; }),
  };
  return h;
}

export { sampleGeo };
export type { AccountRow };
