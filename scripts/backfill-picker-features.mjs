// Computes picker features for the existing Library photos (the Asset Studio does new photos by itself).
// DRY RUN BY DEFAULT: it lists the photos it would do. Add --apply to compute.
//   node scripts/backfill-picker-features.mjs --dsql <endpoint> --library <bucket> [--max N] [--apply]
// Needs: npm run build (it uses the built Studio code), migration 008 applied, and your AWS sign-in. Runs as the database admin.
// Cost: none beyond S3 reads (one original per photo). Safe to run again: a photo with a features row is skipped. Try --max 3 --apply first.
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '../packages/db/dist/index.js';
import { featurePhoto } from '../services/06-asset-studio/dist/picker-features.js';
import { backfill } from './lib/backfill-picker-features.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.library) {
  console.error('Usage: node scripts/backfill-picker-features.mjs --dsql <endpoint> --library <bucket> [--max N] [--apply]');
  process.exit(1);
}
const max = args.max === undefined ? Infinity : Number(args.max);
if (!(max >= 1)) {
  console.error('--max must be 1 or more');
  process.exit(1);
}
const apply = args.apply === true;
const region = process.env.AWS_REGION ?? 'us-east-2';
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
const deps = { db, s3: new S3Client({ region }), bucket: args.library };

try {
  const r = await backfill({ db, compute: (asset) => featurePhoto(deps, asset), max, apply, log: console.log });
  console.log(
    `\n${r.found} photos ${apply ? `looked at: ${r.done} done, ${r.failed} failed, ${r.done ? Math.round(r.ms / r.done) : 0} ms per photo on average.` : 'to do. Dry run, nothing written. Add --apply to compute.'}`
  );
  if (r.failed) process.exitCode = 1;
} finally {
  await db.end?.();
}
