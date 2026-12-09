// READ ONLY. Checks the objective model after migrations and db-roles: tables exist and are empty (or not), and
// the old campaign tables are still there or gone, as expected for the step you are on.
//   node scripts/check-objective-model.mjs --dsql <endpoint> [--expect-old gone|present]
// Prints JSON. Exit code 1 when a new table is missing, or the old tables do not match --expect-old.
import { createDb } from '../packages/db/dist/index.js';

export const NEW_TABLES = ['objectives', 'objective_kpis', 'media_items', 'media_item_assets', 'media_item_reels', 'media_item_schedules', 'media_item_events', 'signup_events'];
export const OLD_TABLES = ['campaigns', 'campaign_assets', 'campaign_reels', 'campaign_approvals', 'campaign_events', 'campaign_schedules', 'campaign_posts', 'campaign_post_assets', 'campaign_post_reels', 'campaign_post_schedules'];

export async function checkObjectiveModel(db, expectOld = 'present') {
  const found = new Set((await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).rows.map((r) => r.table_name));
  const counts = {};
  for (const t of NEW_TABLES.filter((x) => found.has(x))) counts[t] = Number((await db.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);
  const missingNew = NEW_TABLES.filter((t) => !found.has(t));
  const oldPresent = OLD_TABLES.filter((t) => found.has(t));
  const oldOk = expectOld === 'gone' ? oldPresent.length === 0 : oldPresent.length === OLD_TABLES.length;
  return { ok: missingNew.length === 0 && oldOk, missing_new_tables: missingNew, old_tables_present: oldPresent, expect_old: expectOld, new_table_rows: counts };
}

if (process.argv[1]?.endsWith('check-objective-model.mjs')) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const endpoint = arg('--dsql');
  if (!endpoint) {
    console.error('Usage: node scripts/check-objective-model.mjs --dsql <endpoint> [--expect-old gone|present]');
    process.exit(2);
  }
  const db = createDb({ DSQL_ENDPOINT: endpoint, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
  try {
    const r = await checkObjectiveModel(db, arg('--expect-old') ?? 'present');
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exitCode = 1;
  } finally {
    await db.end?.();
  }
}
