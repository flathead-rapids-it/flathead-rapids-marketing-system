// Fills in captured_at for files stored before the capture time was read.
// Safe to run again: it only touches rows where captured_at is still empty.
//   node scripts/backfill-capture-times.mjs --dsql <endpoint> --library <bucket> --quarantine <bucket> [--dry-run]
// Runs as the database admin, with your AWS sign-in (it reads the files from S3).
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '../packages/db/dist/index.js';
import { readCaptureTime } from '../packages/media-meta/dist/index.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.library || !args.quarantine) {
  console.error('Usage: node scripts/backfill-capture-times.mjs --dsql <endpoint> --library <bucket> --quarantine <bucket> [--dry-run]');
  process.exit(1);
}
const dry = args['dry-run'] === true;
const s3 = new S3Client({});
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });

const jobs = [
  // Library assets: the file is in the library bucket.
  { table: 'media_assets', bucket: args.library, where: "captured_at IS NULL AND status = 'active'" },
  // Items still waiting for review: the file is in quarantine. Decided items have no file left.
  { table: 'moderation_results', bucket: args.quarantine, where: "captured_at IS NULL AND status = 'manual_review' AND storage_key IS NOT NULL" },
];

try {
  for (const { table, bucket, where } of jobs) {
    const { rows } = await db.query(`SELECT id, storage_key, mime_type FROM ${table} WHERE ${where}`);
    let found = 0;
    for (const row of rows) {
      const at = await readCaptureTime(s3, bucket, row.storage_key, row.mime_type);
      console.log(`${table} ${row.id}: ${at ? at.toISOString() : 'no time in file'}`);
      if (!at) continue;
      found += 1;
      // media_assets also keeps sort_at (the Library's "taken" order) = captured_at, else created_at.
      const sortAt = table === 'media_assets' ? ', sort_at = $1' : '';
      if (!dry) await db.query(`UPDATE ${table} SET captured_at = $1${sortAt}, updated_at = NOW() WHERE id = $2 AND captured_at IS NULL`, [at, row.id]);
    }
    console.log(`${table}: ${found} of ${rows.length} have a capture time${dry ? ' (dry run, nothing written)' : ''}.\n`);
  }
} finally {
  await db.end?.();
}
