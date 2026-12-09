// READ ONLY. Exports the old planner rows to JSON before the objective model replaces them.
//   node scripts/export-objective-legacy.mjs --dsql <endpoint> [--out <dir>]
// Writes one JSON file per table, plus counts and live-work checks (reel_jobs in flight, schedules not finished).
// Runs as the database admin with your AWS sign-in. Needs: npm run build. Changes nothing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDb } from '../packages/db/dist/index.js';

export const TABLES = [
  'campaigns', 'campaign_assets', 'campaign_reels', 'campaign_approvals', 'campaign_events', 'campaign_schedules',
  'campaign_posts', 'campaign_post_assets', 'campaign_post_reels', 'campaign_post_schedules', 'published_posts', 'publish_attempts', 'reel_jobs',
];

/** Live work that must be empty before the old tables are dropped. */
export const LIVE_CHECKS = {
  schedules_not_finished: `SELECT COUNT(*) AS n FROM campaign_schedules WHERE state IN ('scheduled', 'firing', 'unknown')`,
  post_schedules_not_finished: `SELECT COUNT(*) AS n FROM campaign_post_schedules WHERE state IN ('scheduled', 'firing', 'unknown')`,
  reel_jobs_open: `SELECT COUNT(*) AS n FROM reel_jobs WHERE phase IN ('container', 'processing', 'publishing')`,
};

export async function exportLegacy(db, outDir) {
  mkdirSync(outDir, { recursive: true });
  const counts = {};
  for (const t of TABLES) {
    // Table names come from the constant list above, never from input.
    const { rows } = await db.query(`SELECT * FROM ${t}`);
    counts[t] = rows.length;
    writeFileSync(join(outDir, `${t}.json`), JSON.stringify(rows, null, 2));
  }
  const live = {};
  for (const [k, sql] of Object.entries(LIVE_CHECKS)) live[k] = Number((await db.query(sql)).rows[0]?.n ?? 0);
  const summary = { exported_at: new Date().toISOString(), counts, live, safe_to_drop: Object.values(live).every((n) => n === 0) };
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1]?.endsWith('export-objective-legacy.mjs')) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const endpoint = arg('--dsql');
  if (!endpoint) {
    console.error('Usage: node scripts/export-objective-legacy.mjs --dsql <endpoint> [--out <dir>]');
    process.exit(2);
  }
  const db = createDb({ DSQL_ENDPOINT: endpoint, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
  try {
    console.log(JSON.stringify(await exportLegacy(db, arg('--out') ?? '.review/objective-legacy-export'), null, 2));
  } finally {
    await db.end?.();
  }
}
