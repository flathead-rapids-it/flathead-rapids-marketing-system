// Measures the near-duplicate rule on the real Library. READ ONLY: it reads photos from S3, writes nothing to the database or S3.
//   node scripts/dup-eval.mjs --dsql <endpoint> --library <bucket> [--wide 14]
// Prints numbers and ids only. It never saves or shows a picture (they show children).
//
// Positives: every photo is re-made smaller and recompressed here, then compared with its own original (should match).
// Negatives: every pair of different photos (should not match). Pairs closer than --wide bits are listed with their pixel difference,
// so the threshold can be picked with a margin on both sides.
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { createDb } from '../packages/db/dist/index.js';
import { greySignature, meanAbsDiff, hamming, sameShape, DUP_HAMMING, DUP_MAX_DIFF } from '../services/06-asset-studio/dist/dup-cluster.js';
import { computeFeatures } from '../services/06-asset-studio/dist/picker-features.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);
if (!args.dsql || !args.library) {
  console.error('Usage: node scripts/dup-eval.mjs --dsql <endpoint> --library <bucket> [--wide 14]');
  process.exit(1);
}
const wide = Number(args.wide ?? 14);
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-2' });

const { rows } = await db.query(
  `SELECT m.id, m.storage_key, f.phash, f.width, f.height FROM media_assets m JOIN asset_picker_features f ON f.asset_id = m.id
    WHERE m.media_type = 'photo' AND m.status = 'active' ORDER BY m.id`
);
console.log(`${rows.length} active photos with features`);

const load = async (key) => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: args.library, Key: key }))).Body.transformToByteArray());
const photos = [];
for (const r of rows) {
  const data = await load(r.storage_key);
  photos.push({ id: r.id, data, phash: String(r.phash), width: r.width, height: r.height, sig: await greySignature(data) });
}

// ---- positives
const variants = [
  ['half size', (d) => sharp(d).rotate().resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer()],
  ['small 640', (d) => sharp(d).rotate().resize({ width: 640, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()],
  ['recompressed q40', (d) => sharp(d).rotate().jpeg({ quality: 40 }).toBuffer()],
  ['messenger style 1080 q70', (d) => sharp(d).rotate().resize({ width: 1080, height: 1080, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer()],
];
const pos = new Map(variants.map(([n]) => [n, []]));
for (const p of photos) {
  for (const [name, make] of variants) {
    const v = await make(p.data);
    const meta = await sharp(v).metadata();
    const f = await computeFeatures(v, meta.width, meta.height);
    pos.get(name).push({
      id: p.id,
      hamming: hamming(p.phash, f.phash),
      shapeOk: sameShape(p, { width: meta.width, height: meta.height }),
      diff: meanAbsDiff(p.sig, await greySignature(v)),
    });
  }
}
console.log(`\nPOSITIVES (same picture, re-made). Rule: hamming <= ${DUP_HAMMING}, shape ok, diff <= ${DUP_MAX_DIFF}`);
for (const [name, list] of pos) {
  const maxH = Math.max(...list.map((x) => x.hamming));
  const maxD = Math.max(...list.map((x) => x.diff));
  const caught = list.filter((x) => x.hamming <= DUP_HAMMING && x.shapeOk && x.diff <= DUP_MAX_DIFF).length;
  const missed = list.filter((x) => !(x.hamming <= DUP_HAMMING && x.shapeOk && x.diff <= DUP_MAX_DIFF)).map((x) => `${x.id} (h${x.hamming}, d${x.diff.toFixed(2)})`);
  console.log(`- ${name}: caught ${caught}/${list.length}, worst hamming ${maxH}, worst diff ${maxD.toFixed(2)}${missed.length ? `, missed: ${missed.join('; ')}` : ''}`);
}

// ---- negatives
let pairs = 0;
const close = [];
const diffsAll = [];
for (let i = 0; i < photos.length; i++) {
  for (let j = i + 1; j < photos.length; j++) {
    pairs++;
    const h = hamming(photos[i].phash, photos[j].phash);
    const shape = sameShape(photos[i], photos[j]);
    const diff = meanAbsDiff(photos[i].sig, photos[j].sig);
    diffsAll.push(diff);
    if (h <= wide) close.push({ a: photos[i].id, b: photos[j].id, h, shape, diff });
  }
}
diffsAll.sort((x, y) => x - y);
console.log(`\nALL PAIRS: ${pairs}. Smallest pixel differences of any pair: ${diffsAll.slice(0, 5).map((x) => x.toFixed(2)).join(', ')}`);
console.log(`\nPAIRS WITH HAMMING <= ${wide} (${close.length}). 'rule' = would be called the same picture`);
for (const c of close.sort((x, y) => x.h - y.h || x.diff - y.diff)) {
  const rule = c.h <= DUP_HAMMING && c.shape && c.diff <= DUP_MAX_DIFF;
  console.log(`- ${c.a} ${c.b} hamming ${c.h} shape ${c.shape ? 'same' : 'differs'} diff ${c.diff.toFixed(2)} rule ${rule ? 'DUPLICATE' : 'no'}`);
}
await db.end?.();
