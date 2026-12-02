// Fills media_assets.sort_at for photos stored before migration 003. Small batches (DSQL allows 3,000 rows per transaction).
// Safe to run again. Run it after the migration, again after the catalog Lambda is deployed.
// DRY RUN BY DEFAULT: it counts and lists batches. Add --apply to write.
//   node scripts/backfill-sort-at.mjs --dsql <endpoint> [--batch-size 500] [--max N] [--apply]
// Runs as the database admin, with your AWS sign-in. Needs: npm run build (it uses packages/db/dist).
import { createDb } from '../packages/db/dist/index.js';
import { backfillSortAt, MAX_BATCH } from './lib/backfill-sort-at.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql) {
  console.error('Usage: node scripts/backfill-sort-at.mjs --dsql <endpoint> [--batch-size 500] [--max N] [--apply]');
  process.exit(1);
}
const batchSize = Number(args['batch-size'] ?? 500);
const max = args.max === undefined ? Infinity : Number(args.max);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH || !(max >= 1)) {
  console.error(`--batch-size must be 1-${MAX_BATCH} and --max a positive number`);
  process.exit(1);
}
const apply = args.apply === true;
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
try {
  const r = await backfillSortAt({ db, batchSize, max, apply, log: console.log });
  console.log(`\n${r.found} rows without sort_at; ${apply ? `${r.updated} updated.` : 'dry run, nothing written. Add --apply to write.'}`);
} finally {
  await db.end?.();
}
