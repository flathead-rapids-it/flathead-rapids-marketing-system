// READ ONLY. Checks that every legacy campaign, photo, Reel and schedule has its copy in the posts tables
// (planner migrations 005 and 006): counts and per-row hashes. Prints JSON. Exit code 1 when anything is missing or differs.
//   node scripts/check-posts-backfill.mjs --dsql <endpoint>
// Runs as the database admin with your AWS sign-in. Needs: npm run build. Changes nothing.
import { createDb } from '../packages/db/dist/index.js';
import { checkPostsBackfill } from './lib/check-posts-backfill.mjs';

const i = process.argv.indexOf('--dsql');
const endpoint = i > 0 ? process.argv[i + 1] : undefined;
if (!endpoint) {
  console.error('Usage: node scripts/check-posts-backfill.mjs --dsql <endpoint>');
  process.exit(2);
}
const db = createDb({ DSQL_ENDPOINT: endpoint, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
try {
  const r = await checkPostsBackfill({ db });
  console.log(JSON.stringify(r, null, 2));
  if (!r.ok) {
    console.error('\nSome legacy rows have no copy, or the copy differs. Re-run planner migration 006 (it is safe to repeat).');
    process.exitCode = 1;
  }
} finally {
  await db.end?.();
}
