import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { planRoles, planAdsApiCutover, applyRoles, iamRolesFor, SERVICE_GRANTS, ADS_TABLES, OPTIONAL_TABLES } from '../lib/db-roles.mjs';

const opts = { accountId: '123456789012', prefix: 'frys-staging' };
const sqls = () => planRoles(opts).map((s) => s.sql);

test('ADS_TABLES equals the tables the ads migrations create, and frys_ads is granted each one', () => {
  const dir = new URL('../../services/13-ads-manager/src/db/migrations/', import.meta.url);
  const made = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
    for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) made.push(m[1]);
  }
  assert.deepEqual([...ADS_TABLES].sort(), made.sort());
  for (const t of ADS_TABLES) assert.ok(SERVICE_GRANTS.ads.tables[t], t);
  // No other role touches an ad_ table.
  assert.ok(sqls().every((s) => !/ ON ad_/.test(s) || s.endsWith('TO frys_ads') || s.endsWith('TO frys_ads_api')));
  for (const t of ADS_TABLES) assert.ok(SERVICE_GRANTS.ads_api.tables[t] || t === 'ad_geo_place', t);
});

test('the ads money ledger, audit log and plan history only grow; flags cannot be deleted', () => {
  for (const t of ['ad_spend', 'ad_audit', 'ad_plan_versions']) assert.ok(sqls().includes(`GRANT SELECT, INSERT ON ${t} TO frys_ads`), t);
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE ON ad_flags TO frys_ads'));
});

test('frys_ads only reads what it does not own, and the executor and kill Lambdas sign in as it', () => {
  const p = 'arn:aws:iam::123456789012:role/frys-staging-';
  assert.deepEqual(iamRolesFor('ads', opts), [`${p}ads-executor-lambda`, `${p}ads-kill-lambda`]);
  for (const [t, priv] of Object.entries(SERVICE_GRANTS.ads.tables)) if (!t.startsWith('ad_')) assert.deepEqual(priv, ['SELECT'], t);
});

test('creative tables: ads reads, studio writes, and a missing table is skipped, not fatal', async () => {
  assert.deepEqual(OPTIONAL_TABLES, ['creative_masters', 'creative_variants']);
  assert.ok(sqls().includes('GRANT SELECT ON creative_masters TO frys_ads'));
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE ON creative_variants TO frys_studio'));
  const steps = planRoles(opts).filter((s) => /creative_/.test(s.sql));
  assert.ok(steps.length === 6 && steps.every((s) => s.okIfMissing));
  const db = { query: async () => { throw new Error('relation "creative_masters" does not exist'); } };
  await applyRoles(db, steps);
  // Any other table is still fatal when missing.
  await assert.rejects(applyRoles(db, [{ sql: 'GRANT SELECT ON ad_plans TO frys_ads', okIfExists: false }]), /does not exist/);
});

test('H3: the ads API role cannot write flags, accounts, refs or the ledger, and cannot delete anything', () => {
  const p = 'arn:aws:iam::123456789012:role/frys-staging-';
  assert.deepEqual(iamRolesFor('ads_api', opts), [`${p}ads-api-lambda`, `${p}ads-credentials-lambda`]); // the credentials Lambda shares this read-mostly role (H2)
  const g = SERVICE_GRANTS.ads_api.tables;
  for (const t of ['ad_flags', 'ad_accounts', 'ad_platform_refs', 'ad_spend', 'ad_geo_place']) assert.deepEqual(g[t], ['SELECT'], t);
  for (const t of ['ad_plan_versions', 'ad_audit', 'ad_jobs']) assert.deepEqual(g[t].filter((x) => x !== 'SELECT'), ['INSERT'], t);
  for (const [t, priv] of Object.entries(g)) assert.ok(!priv.includes('DELETE'), t);
  for (const [t, priv] of Object.entries(g)) if (!t.startsWith('ad_')) assert.deepEqual(priv, ['SELECT'], t);
  assert.ok(sqls().includes('CREATE ROLE frys_ads_api WITH LOGIN'));
  assert.ok(sqls().includes(`AWS IAM GRANT frys_ads_api TO '${p}ads-api-lambda'`));
  assert.ok(!sqls().includes(`AWS IAM GRANT frys_ads TO '${p}ads-api-lambda'`));
  // The shared role still writes what the executor and kill need.
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE ON ad_flags TO frys_ads'));
});

test('H3 cut-over: a separate step, never part of a plain run, revokes the API sign-in from frys_ads', () => {
  assert.ok(!sqls().some((s) => /REVOKE/.test(s)));
  assert.deepEqual(planAdsApiCutover(opts).map((s) => s.sql), ["AWS IAM REVOKE frys_ads FROM 'arn:aws:iam::123456789012:role/frys-staging-ads-api-lambda'"]);
  assert.throws(() => planAdsApiCutover({ accountId: 'x', prefix: 'a' }), /account id/);
});
