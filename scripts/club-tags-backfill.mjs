// Club tags backfill: runs Rekognition (DetectLabels + DetectFaces) on each photo, derives club tags
// (services/05-media-catalog/src/clubTags.ts) and writes them with syncClubTags (src/tags.ts).
// DRY RUN BY DEFAULT. Manual tags are never changed; a tag a person removed from a photo is not added back.
//   node scripts/club-tags-backfill.mjs --dsql <endpoint> --bucket <library bucket> --region us-east-2 [--max N] [--chunk 10] [--apply --backup <file.json>]
// --apply needs --backup: the file is written first (every tag link and the JSON tag list of each photo) and --apply stops if it cannot be written.
// Runs as the database admin with your AWS sign-in. Needs: npm run build (it uses services/05-media-catalog/dist and packages/db/dist).
// Safe to run again. Photos only; videos keep their tags.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((p, a, i, all) => (a.startsWith('--') ? [...p, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : p), [])
);
const apply = args.apply === true;
if (!args.dsql || !args.bucket || (apply && typeof args.backup !== 'string')) {
  console.error('Usage: node scripts/club-tags-backfill.mjs --dsql <endpoint> --bucket <library bucket> [--region us-east-2] [--max N] [--chunk 10] [--apply --backup <file.json>]');
  process.exit(1);
}
process.env.DSQL_ENDPOINT = args.dsql;
process.env.DSQL_USER = 'admin';
process.env.DB_POOL_MAX = '1';
const max = args.max ? Number(args.max) : Infinity;
const chunk = Number(args.chunk ?? 10);

const svc = new URL('../services/05-media-catalog/', import.meta.url);
const require = createRequire(new URL('package.json', svc));
const { RekognitionClient, DetectLabelsCommand, DetectFacesCommand } = require('@aws-sdk/client-rekognition');
const { db } = await import(new URL('dist/db/client.js', svc));
const { syncClubTags } = await import(new URL('dist/tags.js', svc));
const { deriveClubTags } = await import(new URL('dist/clubTags.js', svc));
const rek = new RekognitionClient({ region: args.region ?? 'us-east-2' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { rows: photos } = await db.query("SELECT id, storage_key, tags FROM media_assets WHERE media_type = 'photo' AND status <> 'purged' ORDER BY id");
const todo = photos.slice(0, max);

if (apply) {
  const { rows: links } = await db.query('SELECT a.asset_id, t.name, a.source FROM asset_tags a JOIN tags t ON t.id = a.tag_id ORDER BY a.asset_id, t.name');
  const { rows: json } = await db.query("SELECT id, tags FROM media_assets WHERE media_type = 'photo'");
  fs.writeFileSync(args.backup, JSON.stringify({ at: new Date().toISOString(), links, json }));
  console.log(`backup written: ${args.backup} (${links.length} links, ${json.length} photos)`);
}

const totals = { photos: 0, add: {}, retire: {}, skipped_removed: 0, failed: 0 };
const bump = (o, k) => (o[k] = (o[k] ?? 0) + 1);
for (const [i, p] of todo.entries()) {
  try {
    const Image = { S3Object: { Bucket: args.bucket, Name: p.storage_key } };
    const labels = (await rek.send(new DetectLabelsCommand({ Image, MaxLabels: 40, MinConfidence: 55 }))).Labels ?? [];
    const faces = (await rek.send(new DetectFacesCommand({ Image, Attributes: ['ALL'] }))).FaceDetails ?? [];
    const derived = deriveClubTags(labels, faces);
    const r = await syncClubTags(p.id, derived, { jsonTags: p.tags, dryRun: !apply });
    totals.photos++;
    r.add.forEach((n) => bump(totals.add, n));
    r.retire.forEach((n) => bump(totals.retire, n));
    totals.skipped_removed += r.skipped_removed.length;
    console.log(`${p.id.slice(0, 8)} +[${r.add.join(', ')}] -[${r.retire.join(', ')}]${r.skipped_removed.length ? ` kept-removed[${r.skipped_removed.join(', ')}]` : ''}`);
  } catch (err) {
    totals.failed++;
    console.error(`${p.id} FAILED ${String(err).slice(0, 150)}`);
  }
  if ((i + 1) % chunk === 0) console.log(`-- chunk done: ${i + 1}/${todo.length}`);
  await sleep(300);
}
console.log(`\n${apply ? 'APPLIED' : 'DRY RUN (nothing written)'}`, JSON.stringify(totals, null, 1));
await db.end?.();
