// Rates the Reel photo picker. READ ONLY: it reads the database and the Library bucket and writes files on THIS computer only.
//
// 1) Make 20 sets (3 moods, at least 6 event windows, 10 photos each). Each set gets 3 blind contact sheets: the picker's set,
//    a random set and the newest set from the same window. Which sheet is which stays in key.json.
//      node scripts/pick-eval.mjs --dsql <endpoint> --library <bucket> [--out ./pick-eval-out] [--seed 1]
// 2) Open <out>/sheets/*.jpg and fill in <out>/ratings.csv (one row per sheet).
// 3) Score the ratings against the plan's pass bar:
//      node scripts/pick-eval.mjs --score <out>
// Needs: npm run build, your AWS sign-in (runs as the database admin), picker features and face scans filled in.
// The sheets show children's photos. Keep <out> on this computer. Never upload or share it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { baselines, csvCell, eventWindows, MIN_WINDOWS, parseCsv, RATING_COLUMNS, rng, SET_COUNT, SET_SIZE, setPlan, shuffle, summarize } from './lib/pick-eval.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs), [])
);

if (args.score) {
  const dir = String(args.score);
  const key = JSON.parse(readFileSync(join(dir, 'key.json'), 'utf8'));
  const s = summarize(parseCsv(readFileSync(join(dir, 'ratings.csv'), 'utf8')), key);
  console.log(JSON.stringify(s, null, 2));
  if (!s.pass) console.log('\nNo rated picker sheets yet.');
  else {
    const p = s.pass;
    console.log(`\nPass bar for the picker (plan section 5): mean "make sense" >= 4.0: ${p.make_sense_4 ? 'yes' : 'NO'}; >= 70% postable: ${p.postable_70 ? 'yes' : 'NO'}; no child over-shown: ${p.no_over_shown ? 'yes' : 'NO'}; beats random: ${p.beats_random}; beats newest: ${p.beats_newest}.`);
    console.log('Non-approved photos: the picker reads media_assets only (rows exist only after Media Guard approval); the run below checks every pick again.');
  }
  process.exit(0);
}

if (!args.dsql || !args.library) {
  console.error('Usage: node scripts/pick-eval.mjs --dsql <endpoint> --library <bucket> [--out dir] [--seed N]\n       node scripts/pick-eval.mjs --score <out dir>');
  process.exit(1);
}

const { createDb } = await import('../packages/db/dist/index.js');
const { pick, PICK_RULES } = await import('../packages/reel-plan/dist/index.js');
const { loadPool } = await import('../services/06-asset-studio/dist/picker-data.js');

const out = String(args.out && args.out !== true ? args.out : './pick-eval-out');
const seed = Number(args.seed ?? 1);
const region = process.env.AWS_REGION ?? 'us-east-2';
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
const s3 = new S3Client({ region });
const TILE_W = 300;
const TILE_H = 400;
const COLS = 5;

try {
  const pool = await loadPool({ db });
  // Same hard rules as the picker, so the baselines are fair: a random or newest set of photos that could have been picked.
  const usable = pool.candidates.filter((c) => c.scanned && Math.min(c.width, c.height) >= PICK_RULES.minShortSide && c.sharpness >= PICK_RULES.minSharpness);
  console.log(`${pool.candidates.length} photos with features (${pool.no_features} without), ${usable.length} usable.`);
  const { unit, windows } = eventWindows(usable);
  if (windows.length < MIN_WINDOWS) console.warn(`WARNING: only ${windows.length} event ${unit} windows have enough photos (the plan wants at least ${MIN_WINDOWS}). Run the picker feature and face backfills, then try again.`);
  const plan = setPlan(windows, SET_COUNT);
  if (!plan.length) throw new Error('No window has enough usable photos to build a set.');

  const rand = rng(seed);
  const sets = plan.map((s) => {
    const r = pick({ mood: s.mood, count: SET_SIZE, candidates: s.window.items });
    const b = baselines(s.window.items, SET_SIZE, rand);
    // Check again that every pick is a photo the loader returned (active, approved by construction, not rejected).
    const known = new Set(pool.candidates.map((c) => c.id));
    const bad = r.picks.filter((p) => !known.has(p.id));
    if (bad.length) throw new Error(`${s.id}: ${bad.length} picks are not in the approved pool. This is a bug.`);
    return { id: s.id, mood: s.mood, window: s.window.key, picker: r.picks.map((p) => ({ id: p.id, score: p.score, shot: p.shot, role: p.role, reasons: p.reasons })), warnings: r.warnings, random: b.random, newest: b.newest };
  });

  const ids = [...new Set(sets.flatMap((s) => [...s.picker.map((p) => p.id), ...s.random, ...s.newest]))];
  const keys = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { rows } = await db.query(
      `SELECT a.id, a.storage_key, t.storage_key AS thumb_key FROM media_assets a LEFT JOIN asset_thumbs t ON t.asset_id = a.id WHERE a.id IN (${chunk.map((_, j) => `$${j + 1}`).join(', ')})`,
      chunk
    );
    for (const r of rows) keys.set(r.id, r.thumb_key ?? r.storage_key);
  }

  const tiles = new Map();
  async function tile(id) {
    if (tiles.has(id)) return tiles.get(id);
    const k = keys.get(id);
    let buf;
    if (k) {
      const o = await s3.send(new GetObjectCommand({ Bucket: String(args.library), Key: k }));
      buf = await sharp(Buffer.from(await o.Body.transformToByteArray())).rotate().resize(TILE_W, TILE_H, { fit: 'cover' }).jpeg({ quality: 80 }).toBuffer();
    } else {
      buf = await sharp({ create: { width: TILE_W, height: TILE_H, channels: 3, background: '#888' } }).jpeg().toBuffer();
    }
    tiles.set(id, buf);
    return buf;
  }

  async function sheet(list, label) {
    const rows = Math.ceil(list.length / COLS);
    const comps = [];
    for (let i = 0; i < list.length; i++) {
      const x = (i % COLS) * TILE_W;
      const y = Math.floor(i / COLS) * TILE_H;
      comps.push({ input: await tile(list[i]), left: x, top: y });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="44"><rect width="60" height="44" fill="#000" fill-opacity="0.65"/><text x="30" y="32" font-size="28" font-family="sans-serif" fill="#fff" text-anchor="middle">${i + 1}</text></svg>`;
      comps.push({ input: Buffer.from(svg), left: x, top: y });
    }
    const header = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${COLS * TILE_W}" height="44"><rect width="100%" height="44" fill="#fff"/><text x="12" y="32" font-size="26" font-family="sans-serif" fill="#000">${label}</text></svg>`);
    comps.forEach((c) => (c.top += 44));
    comps.push({ input: header, left: 0, top: 0 });
    return sharp({ create: { width: COLS * TILE_W, height: rows * TILE_H + 44, channels: 3, background: '#fff' } }).composite(comps).jpeg({ quality: 82 }).toBuffer();
  }

  mkdirSync(join(out, 'sheets'), { recursive: true });
  const keyRows = [];
  const csv = [['set', 'sheet', 'mood', 'event', ...RATING_COLUMNS].map(csvCell).join(',')];
  for (const s of sets) {
    const variants = shuffle(
      [
        { kind: 'picker', ids: s.picker.map((p) => p.id) },
        { kind: 'random', ids: s.random },
        { kind: 'newest', ids: s.newest },
      ],
      rand
    );
    for (let i = 0; i < variants.length; i++) {
      const name = 'ABC'[i];
      writeFileSync(join(out, 'sheets', `${s.id}-${name}.jpg`), await sheet(variants[i].ids, `${s.id}-${name}   mood: ${s.mood}   event: ${s.window}`));
      keyRows.push({ set: s.id, sheet: name, kind: variants[i].kind });
      csv.push([s.id, name, s.mood, s.window, ...RATING_COLUMNS.map(() => '')].map(csvCell).join(','));
    }
    console.log(`${s.id} ${s.mood} ${s.window}: ${s.picker.length} picked${s.warnings.length ? ` (${s.warnings.join('; ')})` : ''}`);
  }
  writeFileSync(join(out, 'sets.json'), JSON.stringify({ seed, unit, sets }, null, 2));
  writeFileSync(join(out, 'key.json'), JSON.stringify({ sheets: keyRows }, null, 2));
  writeFileSync(join(out, 'ratings.csv'), `${csv.join('\n')}\n`);
  console.log(`\nDone. ${sets.length} sets, ${keyRows.length} sheets in ${join(out, 'sheets')}. Fill in ${join(out, 'ratings.csv')}, then run: node scripts/pick-eval.mjs --score ${out}`);
  console.log('The sheets show children\'s photos. Keep this folder on this computer.');
} finally {
  await db.end?.();
}
