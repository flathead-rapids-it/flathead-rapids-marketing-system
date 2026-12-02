// Makes playback copies (index at the start, plus a poster) for existing videos that have none.
// It asks the real playback Lambda, one video at a time, so the same Linux ffmpeg does the work.
// Safe to run again: it only picks videos with no asset_playback row, and the Lambda skips a video that has one.
// Originals are never changed.
// DRY RUN BY DEFAULT: it lists what it would do. Add --apply to write.
//   node scripts/backfill-playback.mjs --dsql <endpoint> --function <lambda name> [--batch-size 10] [--max 5] [--apply]
// Needs: the asset_playback migration applied, the playback Lambda deployed, and your AWS sign-in
// (database admin, and lambda:InvokeFunction). Needs npm run build (it uses the built database package).
// Try --max 1 --apply first, play it in the Library, then run the rest.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from '../packages/db/dist/index.js';
import { backfill, syntheticEvent } from './lib/backfill-playback.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.function) {
  console.error('Usage: node scripts/backfill-playback.mjs --dsql <endpoint> --function <lambda name> [--batch-size 10] [--max N] [--apply]');
  process.exit(1);
}
const batchSize = Number(args['batch-size'] ?? 10);
const max = args.max === undefined ? Infinity : Number(args.max);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100 || !(max >= 1)) {
  console.error('--batch-size must be 1-100 and --max a positive number');
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(args.function))) {
  console.error('--function must be a Lambda function name');
  process.exit(1);
}
const apply = args.apply === true;
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });

// One synchronous call per video; a re-encode can take minutes, so the CLI read timeout is off.
const invoke = (assetId) => {
  const dir = mkdtempSync(join(tmpdir(), 'playback-invoke-'));
  try {
    const res = join(dir, 'out.json');
    execFileSync('aws', ['lambda', 'invoke', '--function-name', args.function, '--cli-binary-format', 'raw-in-base64-out', '--cli-read-timeout', '0',
      '--payload', JSON.stringify(syntheticEvent(assetId)), '--query', 'FunctionError', '--output', 'text', res], { stdio: ['ignore', 'ignore', 'inherit'] });
    const body = readFileSync(res, 'utf8');
    if (/errorMessage/.test(body)) throw new Error(body.slice(0, 300));
    return JSON.parse(body);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

try {
  const r = await backfill({ db, invoke, batchSize, max, apply, log: console.log });
  console.log(`\n${r.found} videos without a playback copy; ${apply ? `${r.made} done, ${r.failed} failed.` : 'dry run, nothing written. Add --apply to write.'}`);
  if (r.failed) process.exitCode = 1;
} finally {
  await db.end?.();
}
