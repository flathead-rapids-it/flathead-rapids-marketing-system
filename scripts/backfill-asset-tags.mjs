// Library DAM D1 backfills (see scripts/lib/backfill-asset-tags.mjs). Run after migrations 005 to 007 and db-roles.
// DRY RUN BY DEFAULT: it counts and lists batches. Add --apply to write. Safe to run again.
//   node scripts/backfill-asset-tags.mjs --dsql <endpoint> [--step tags|keys|all] [--batch-size 100] [--max N] [--apply]
//   --step tags: copy media_assets.tags into tags and asset_tags.   --step keys: rating = 0 and name_sort where NULL.
// Runs as the database admin, with your AWS sign-in. Needs: npm run build (it uses packages/db/dist).
import { createDb } from '../packages/db/dist/index.js';
import { backfillKeys, backfillTags, MAX_ROWS } from './lib/backfill-asset-tags.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
const step = args.step ?? 'all';
if (!args.dsql || !['tags', 'keys', 'all'].includes(step)) {
  console.error('Usage: node scripts/backfill-asset-tags.mjs --dsql <endpoint> [--step tags|keys|all] [--batch-size 100] [--max N] [--apply]');
  process.exit(1);
}
const batchSize = Number(args['batch-size'] ?? 100);
const max = args.max === undefined ? Infinity : Number(args.max);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_ROWS || !(max >= 1)) {
  console.error(`--batch-size must be 1-${MAX_ROWS} and --max a positive number`);
  process.exit(1);
}
const apply = args.apply === true;
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
try {
  if (step === 'tags' || step === 'all') {
    const r = await backfillTags({ db, batchSize, max, apply, log: console.log });
    console.log(`\ntags: ${r.assets} photos read; ${r.tags_created} tags and ${r.links_created} links ${apply ? 'written.' : 'would be written (dry run). Add --apply to write.'}`);
  }
  if (step === 'keys' || step === 'all') {
    const r = await backfillKeys({ db, batchSize: Math.max(batchSize, 500), max, apply, log: console.log });
    console.log(`\nkeys: ${r.found} photos without rating or name_sort; ${apply ? `${r.updated} updated.` : 'dry run, nothing written. Add --apply to write.'}`);
  }
} finally {
  await db.end?.();
}
