// Gives face IDs to the existing Library photos (the Asset Studio does new photos by itself).
// DRY RUN BY DEFAULT: it lists the photos it would scan. Add --apply to scan.
//   node scripts/backfill-faces.mjs --dsql <endpoint> --library <bucket> --collection <id> [--max N] [--budget USD] [--apply]
// Needs: npm run build (it uses the built Studio code), migration 006 applied, the Rekognition collection made by
// Terraform (infra/terraform/faces.tf), and your AWS sign-in. Runs as the database admin.
// Cost: about $0.001 per Rekognition call (one per photo plus one per face found). The budget is at most $5.
// Safe to run again: a photo with a face_scans row is skipped. Try --max 3 --apply first.
import { S3Client } from '@aws-sdk/client-s3';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { createDb } from '../packages/db/dist/index.js';
import { scanPhoto } from '../services/06-asset-studio/dist/faces.js';
import { backfill, HARD_BUDGET_USD } from './lib/backfill-faces.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.library || !args.collection) {
  console.error('Usage: node scripts/backfill-faces.mjs --dsql <endpoint> --library <bucket> --collection <id> [--max N] [--budget USD] [--apply]');
  process.exit(1);
}
const max = args.max === undefined ? Infinity : Number(args.max);
const budget = args.budget === undefined ? HARD_BUDGET_USD : Number(args.budget);
if (!(max >= 1) || !(budget > 0) || budget > HARD_BUDGET_USD) {
  console.error(`--max must be 1 or more and --budget between 0 and ${HARD_BUDGET_USD}`);
  process.exit(1);
}
const apply = args.apply === true;
const region = process.env.AWS_REGION ?? 'us-east-2';
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
const deps = { db, s3: new S3Client({ region }), rekognition: new RekognitionClient({ region }), bucket: args.library, collection: args.collection };

try {
  const r = await backfill({ db, scan: (asset) => scanPhoto(deps, asset), max, budget, apply, log: console.log });
  console.log(
    `\n${r.found} photos ${apply ? `looked at: ${r.scanned} scanned, ${r.failed} failed, ${r.faces} faces found, ${r.created} new face IDs, ${r.calls} Rekognition calls (about $${r.spent.toFixed(3)}).` : 'to scan. Dry run, nothing written. Add --apply to scan.'}`
  );
  if (r.stopped) console.log(`Stopped: ${r.stopped}. Run again to continue.`);
  if (r.failed) process.exitCode = 1;
} finally {
  await db.end?.();
}
