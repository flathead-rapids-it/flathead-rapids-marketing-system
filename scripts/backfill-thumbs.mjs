// Makes library thumbnails (thumbs/<id>.jpg, 400 px wide) for photos that have none.
// Safe to run again: it only picks photos with no asset_thumbs row, and rewrites the same key.
// Photos only. No Rekognition. Post images (crops) are never touched.
// DRY RUN BY DEFAULT: it lists what it would do. Add --apply to write.
//   node scripts/backfill-thumbs.mjs --dsql <endpoint> --library <bucket> [--batch-size 25] [--max 100] [--apply]
// Needs: npm run build (it uses the built Studio code), the asset_thumbs migration applied,
// and your AWS sign-in with access to the library bucket. Runs as the database admin.
// Try --max 20 --apply first, look at the grid, then run the rest.
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { createDb } from '../packages/db/dist/index.js';
import { makeThumb } from '../services/06-asset-studio/dist/thumbs.js';
import { backfill } from './lib/backfill-thumbs.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.library) {
  console.error('Usage: node scripts/backfill-thumbs.mjs --dsql <endpoint> --library <bucket> [--batch-size 25] [--max N] [--apply]');
  process.exit(1);
}
const batchSize = Number(args['batch-size'] ?? 25);
const max = args.max === undefined ? Infinity : Number(args.max);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200 || !(max >= 1)) {
  console.error('--batch-size must be 1-200 and --max a positive number');
  process.exit(1);
}
const apply = args.apply === true;
const s3 = new S3Client({});
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });

const readOriginal = async (key) => {
  const out = await s3.send(new GetObjectCommand({ Bucket: args.library, Key: key }));
  return Buffer.from(await out.Body.transformToByteArray());
};

try {
  const r = await backfill({ db, readOriginal, makeThumb: (id, buf) => makeThumb({ db, s3, bucket: args.library }, id, buf), batchSize, max, apply, log: console.log });
  console.log(`\n${r.found} photos without a thumbnail; ${apply ? `${r.made} made, ${r.failed} failed.` : 'dry run, nothing written. Add --apply to write.'}`);
  if (r.failed) process.exitCode = 1;
} finally {
  await db.end?.();
}
