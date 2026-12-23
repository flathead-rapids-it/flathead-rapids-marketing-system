// Gives face IDs to the OLD Library (the Asset Studio does new uploads by itself). See docs in .review/faces-round4-build.md (runbook).
//
//   node scripts/backfill-faces.mjs --dsql <endpoint> --library <bucket> --collection <id> [mode] [options]
//
// Modes (nothing is scanned unless --apply is given with a real-run mode):
//   (none)                       DRY RUN: counts, cost sheet, gates. Calls nothing, writes nothing.
//   --status                     how far the Library is and what this month cost (add --tag <tag> for one run)
//   --apply --budget <USD>       REAL RUN. Refused unless the owner decision 'accept' is recorded (see --record-decision).
//   --record-decision accept|optout --by <name>  the owner records the decision (face_flags owner_decision, with name and date). Only 'accept' opens a real run.
//   --undo-since <ISO time>      list the photos scanned since then; with --apply take their faces out (refuses named groups)
// Options: --media photos|videos|both (default photos), --max N, --rate N (assets a second, default 1), --tag <name>,
//          --include-named (undo only).
// Needs: npm run build (it uses the built Studio code), the face migrations, and your AWS sign-in. Runs as the database admin.
// Safe to run again: a scanned item is skipped, so a second run continues where the first stopped.
import { S3Client } from '@aws-sdk/client-s3';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { createDb } from '../packages/db/dist/index.js';
import { removeAssetFaces, scanPhoto } from '../services/06-asset-studio/dist/faces.js';
import { scanVideo } from '../services/06-asset-studio/dist/face-video.js';
import { monthlyCapUsd } from '../services/06-asset-studio/dist/face-config.js';
import { backfill, dryRun, recordDecision, status, undoSince, DEFAULT_RATE } from './lib/backfill-faces.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : pairs), [])
);
const USAGE = 'Usage: node scripts/backfill-faces.mjs --dsql <endpoint> --library <bucket> --collection <id> [--status | --apply --budget <USD> | --record-decision accept|optout --by <name> | --undo-since <time> [--apply]] [--media photos|videos|both] [--max N] [--rate N] [--tag name]';
if (!args.dsql || !args.library || !args.collection) {
  console.error(USAGE);
  process.exit(1);
}
const apply = args.apply === true;
const media = args.media ?? 'photos';
if (!['photos', 'videos', 'both'].includes(media)) {
  console.error('--media must be photos, videos or both');
  process.exit(1);
}
const num = (v, d) => (v === undefined ? d : Number(v));
const region = process.env.AWS_REGION ?? 'us-east-2';
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '2' });
const deps = { db, s3: new S3Client({ region }), rekognition: new RekognitionClient({ region }), bucket: args.library, collection: args.collection };
const monthlyCap = monthlyCapUsd();
const tag = typeof args.tag === 'string' ? args.tag : `backfill-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`;

try {
  if (args['record-decision'] !== undefined) {
    if (typeof args.by !== 'string') throw new Error('--record-decision needs --by "<your name>".');
    await recordDecision(db, args['record-decision'], args.by);
    console.log(`Recorded: owner decision "${args['record-decision']}", by ${args.by}. ${args['record-decision'] === 'accept' ? 'A real run is now allowed (it still needs --apply and --budget).' : 'A real run stays refused.'}`);
  } else if (args.status) {
    await status({ db, monthlyCap, tag: typeof args.tag === 'string' ? args.tag : undefined, log: console.log });
  } else if (args['undo-since']) {
    const r = await undoSince({ db, since: String(args['undo-since']), apply, includeNamed: args['include-named'] === true, remove: (id) => removeAssetFaces(deps, id, { keepNamed: !(args['include-named'] === true) }), log: console.log });
    console.log(apply ? `Removed the faces of ${r.removed} photo(s). They can be scanned again.` : '');
  } else if (!apply) {
    await dryRun({ db, media, monthlyCap, log: console.log });
  } else {
    console.log(`Real run ${tag}: ${media}, budget ${args.budget ?? '(missing)'} USD, ${num(args.rate, DEFAULT_RATE)} a second. Stop with Ctrl-C any time; run again to continue.`);
    const r = await backfill({
      db, media, tag, monthlyCap,
      scan: (asset, o) => scanPhoto(deps, asset, o),
      scanVideo: (asset, o) => scanVideo(deps, asset, o),
      max: args.max === undefined ? Infinity : Number(args.max),
      budget: num(args.budget, undefined),
      rate: num(args.rate, DEFAULT_RATE),
      log: console.log,
    });
    console.log(`\nLooked at ${r.looked}: ${r.scanned} scanned, ${r.skipped} skipped, ${r.failed} failed; ${r.faces} faces, ${r.created} new face IDs, ${r.calls} Rekognition calls, spent $${r.spent.toFixed(3)} (tag ${r.tag}).`);
    if (r.stopped) console.log(`Stopped: ${r.stopped}. Run again to continue.`);
    if (r.failed) process.exitCode = 1;
  }
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await db.end?.();
}
