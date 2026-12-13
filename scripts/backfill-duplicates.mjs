// Finds duplicate photos in the existing Library. Hides the worse copies only when told to. Never deletes anything.
//   Dry run (default, writes only the report):
//     node scripts/backfill-duplicates.mjs --dsql <endpoint> --library <bucket> [--report <file.md>]
//   Apply (after reading the report; --confirm must equal the number of copies the report says it will hide):
//     node scripts/backfill-duplicates.mjs --dsql <endpoint> --library <bucket> --apply --confirm <N> --log <run-log.json>
//   Undo a whole run (brings every copy in the log back; one copy can also be undone in the Library):
//     node scripts/backfill-duplicates.mjs --dsql <endpoint> --revert <run-log.json>
// Needs: npm run build, migrations 004, 005, 010, 011 applied, and your AWS sign-in. Runs as the database admin.
// Cost: none beyond S3 reads (each original once). Safe to run again: copies that already have a duplicate row are skipped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { createDb } from '../packages/db/dist/index.js';
import { analyze, applyClusters, applyProblems, copiesToHide, loadPhotos, renderReport, revertRun } from './lib/backfill-duplicates.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : pairs), [])
);
const usage = 'Usage: node scripts/backfill-duplicates.mjs --dsql <endpoint> --library <bucket> [--report f.md] [--apply --confirm N --log run.json] | --dsql <endpoint> --revert run.json';
if (!args.dsql || (!args.library && !args.revert)) {
  console.error(usage);
  process.exit(1);
}
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });

try {
  if (args.revert) {
    if (typeof args.revert !== 'string' || !existsSync(args.revert)) throw new Error(`Run log not found: ${args.revert}`);
    const runLog = JSON.parse(readFileSync(args.revert, 'utf8'));
    const r = await revertRun({ db, runLog, log: console.log });
    console.log(`\nBrought back ${r.back} of ${(runLog.hidden ?? []).length} copies. Nothing was deleted.`);
  } else {
    const apply = args.apply === true;
    if (apply && (typeof args.log !== 'string' || args.confirm === undefined)) throw new Error('--apply needs --confirm <N> and --log <run-log.json>. ' + usage);
    const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-2' });
    const readOriginal = async (key) => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: args.library, Key: key }))).Body.transformToByteArray());

    const loaded = await loadPhotos(db);
    console.log(`${loaded.total} active photos, ${loaded.alreadyLinked} already linked. Reading the originals once each...`);
    const result = await analyze({ photos: loaded.photos, keepersWithHidden: loaded.keepersWithHidden, readOriginal, log: console.log });
    const n = copiesToHide(result.clusters);
    console.log(`${result.clusters.length} clusters, ${n} copies would be hidden, ${result.failed.length} photos could not be read.`);

    const cmd = process.argv.slice(2).join(' ');
    if (!apply) {
      const report = typeof args.report === 'string' ? args.report : 'duplicate-images-dryrun.md';
      writeFileSync(report, renderReport({ result, loaded, apply: false, generatedAt: new Date().toISOString(), cmd: `node scripts/backfill-duplicates.mjs ${cmd}` }));
      console.log(`Dry run. Nothing written to the database. Report: ${report}`);
    } else {
      const problems = applyProblems({ clusters: result.clusters, confirm: args.confirm, total: loaded.total, allowMany: args['allow-many'] === true });
      if (problems.length) throw new Error(problems.join('\n'));
      if (result.failed.length) throw new Error(`${result.failed.length} photos could not be read. Fix that, run the dry run again, then apply.`);
      const at = new Date().toISOString();
      const save = ({ hidden, skipped }) => writeFileSync(args.log, JSON.stringify({ at, hidden, skipped }, null, 2));
      save({ hidden: [], skipped: [] }); // the file exists before anything is written to the database
      const out = await applyClusters({ db, clusters: result.clusters, hashesToStore: result.hashesToStore, log: console.log, onProgress: save });
      save(out);
      console.log(`\nHid ${out.hidden.length} copies, skipped ${out.skipped.length}. Run log: ${args.log}. To undo it all: --revert ${args.log}`);
    }
  }
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await db.end?.();
}
