import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { analyze, applyClusters, applyProblems, copiesToHide, loadPhotos, renderReport, revertRun, sha256Of } from '../lib/backfill-duplicates.mjs';
import { computeFeatures } from '../../services/06-asset-studio/dist/picker-features.js';

async function scene(w, h, flip = false) {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const xx = flip ? w - 1 - x : x;
      px[i] = xx < w / 3 ? 230 : xx < (2 * w) / 3 ? (y < h / 2 ? 30 : 140) : y < h / 3 ? 90 : 200;
      px[i + 1] = y < h / 2 ? 60 : 180;
      px[i + 2] = xx < w / 2 ? 200 : 20;
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

const id = (n) => `0000000${n}-0000-4000-8000-000000000000`;

/** A fake database that knows only the statements the backfill sends. */
function fakeDb(state) {
  const log = [];
  return {
    log,
    query: async (sql, p = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      log.push(q);
      if (/^DELETE/i.test(q)) throw new Error('the backfill must never delete');
      if (q.includes('FROM media_assets m JOIN asset_picker_features')) return { rows: state.photos.map((x) => ({ ...x })) };
      if (q.startsWith('SELECT asset_id, keeper_id, state FROM asset_dup_links')) return { rows: state.links.map((l) => ({ ...l })) };
      if (q.startsWith('UPDATE media_assets SET content_sha256')) {
        const ph = state.photos.find((x) => x.id === p[0]);
        if (ph && !ph.content_sha256) ph.content_sha256 = p[1];
        return { rows: [] };
      }
      if (q.startsWith('SELECT id FROM media_assets')) return { rows: state.photos.filter((x) => p.includes(x.id) && !state.deleted?.has(x.id)).map((x) => ({ id: x.id })) };
      if (q.startsWith('SELECT asset_id FROM asset_dup_links')) return { rows: state.links.filter((l) => p.includes(l.asset_id)).map((l) => ({ asset_id: l.asset_id })) };
      if (q.startsWith('UPDATE asset_dup_links SET keeper_id')) {
        state.links.filter((l) => l.keeper_id === p[2]).forEach((l) => ((l.keeper_id = p[0]), (l.cluster_id = p[1])));
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO asset_dup_links')) {
        if (!state.links.some((l) => l.asset_id === p[0])) state.links.push({ asset_id: p[0], keeper_id: p[1], cluster_id: p[2], kind: p[3], state: 'hidden' });
        return { rows: [] };
      }
      if (q.startsWith("UPDATE asset_dup_links SET state = 'undone'")) {
        const l = state.links.find((x) => x.asset_id === p[0] && x.state === 'hidden');
        if (l) l.state = 'undone';
        return { rows: l ? [{ asset_id: p[0] }] : [] };
      }
      throw new Error('unexpected SQL: ' + q);
    },
  };
}

let files;
let state;
async function setup() {
  const big = await scene(1600, 1200);
  const small = await sharp(big).resize(640, 480).jpeg({ quality: 60 }).toBuffer();
  const other = await scene(1600, 1200, true);
  files = { 'k/big': big, 'k/small': small, 'k/copy': big, 'k/other': other };
  const row = async (n, key, over = {}) => {
    const data = files[key];
    const meta = await sharp(data).metadata();
    const f = await computeFeatures(data, meta.width, meta.height);
    return { id: id(n), storage_key: key, size_bytes: String(data.length), captured_at: '2026-11-01T10:00:00Z', created_at: `2026-11-0${n}T10:00:00Z`, content_sha256: null, width: meta.width, height: meta.height, phash: f.phash, ...over };
  };
  state = { photos: [await row(1, 'k/big'), await row(2, 'k/small'), await row(3, 'k/copy'), await row(4, 'k/other')], links: [] };
}
const readOriginal = async (key) => files[key];

async function dry() {
  const db = fakeDb(state);
  const loaded = await loadPhotos(db);
  const result = await analyze({ photos: loaded.photos, keepersWithHidden: loaded.keepersWithHidden, readOriginal });
  return { db, loaded, result };
}

test('dry run: groups the exact copy and the smaller copy under the biggest photo, leaves the different picture alone, writes nothing', async () => {
  await setup();
  const { db, result } = await dry();
  assert.equal(result.clusters.length, 1);
  const c = result.clusters[0];
  assert.equal(c.plan.keeperId, id(1)); // more pixels, uploaded first
  assert.deepEqual(c.plan.losers.map((l) => l.id).sort(), [id(2), id(3)]);
  assert.equal(c.plan.losers.find((l) => l.id === id(3)).kind, 'exact');
  assert.equal(c.plan.losers.find((l) => l.id === id(2)).kind, 'near');
  assert.equal(copiesToHide(result.clusters), 2);
  assert.equal(result.hashesToStore.length, 4);
  assert.ok(db.log.every((q) => q.startsWith('SELECT')), 'only reads');
});

test('report has counts and ids, says dry run, and names no file', async () => {
  await setup();
  const { loaded, result } = await dry();
  const md = renderReport({ result, loaded, apply: false, generatedAt: '2026-12-13', cmd: 'x' });
  assert.match(md, /Dry run. Nothing was written/);
  assert.match(md, /Copies that would be hidden \| 2 \(1 same file, 1 same picture/);
  assert.ok(md.includes(id(1)) && md.includes(id(2)) && md.includes(id(3)));
  assert.ok(!md.includes('k/big'), 'no storage keys');
  assert.match(md, /--confirm 2/);
});

test('apply is refused without the right --confirm number, or when it would hide too much', async () => {
  await setup();
  const { result } = await dry();
  assert.equal(applyProblems({ clusters: result.clusters, confirm: 2, total: 69, allowMany: false }).length, 0);
  assert.equal(applyProblems({ clusters: result.clusters, confirm: undefined, total: 69, allowMany: false }).length, 1);
  assert.equal(applyProblems({ clusters: result.clusters, confirm: 1, total: 69, allowMany: false }).length, 1);
  assert.equal(applyProblems({ clusters: [], confirm: 0, total: 69, allowMany: false }).length >= 1, true);
  // 2 of 4 photos is over 15% and over the floor of 5? floor is 5, so 2 is allowed. 6 of 10 is not.
  const many = { clusters: [{ plan: { losers: new Array(6).fill({}) } }], confirm: 6, total: 10, allowMany: false };
  assert.equal(applyProblems(many).length, 1);
  assert.equal(applyProblems({ ...many, allowMany: true }).length, 0);
});

test('apply hides the worse copies, stores hashes, deletes nothing; revert brings every copy back', async () => {
  await setup();
  const { db, result } = await dry();
  const out = await applyClusters({ db, clusters: result.clusters, hashesToStore: result.hashesToStore });
  assert.deepEqual(out.hidden.sort(), [id(2), id(3)]);
  assert.deepEqual(state.links.map((l) => [l.asset_id, l.keeper_id, l.state]).sort(), [[id(2), id(1), 'hidden'], [id(3), id(1), 'hidden']]);
  assert.ok(state.photos.every((p) => p.content_sha256 === sha256Of(files[p.storage_key])));
  assert.ok(!db.log.some((q) => /^DELETE/i.test(q)));

  const back = await revertRun({ db, runLog: { hidden: out.hidden } });
  assert.equal(back.back, 2);
  assert.ok(state.links.every((l) => l.state === 'undone'));
  // A second revert changes nothing.
  assert.equal((await revertRun({ db, runLog: { hidden: out.hidden } })).back, 0);
});

test('a run is safe to repeat: hidden and brought-back copies are skipped, never hidden again', async () => {
  await setup();
  let { db, result } = await dry();
  const first = await applyClusters({ db, clusters: result.clusters, hashesToStore: result.hashesToStore });
  await revertRun({ db, runLog: { hidden: [id(2)] } }); // a person brought one back
  ({ db, result } = await dry());
  assert.equal(copiesToHide(result.clusters), 0, 'linked photos (hidden or brought back) are left out of the analysis');
  assert.equal(first.hidden.length, 2);
});

test('apply skips a copy that was deleted or linked since the dry run, and a cluster whose keeper is gone', async () => {
  await setup();
  const { db, result } = await dry();
  state.deleted = new Set([id(3)]);
  state.links.push({ asset_id: id(2), keeper_id: id(1), cluster_id: 'c', kind: 'near', state: 'undone' });
  const out = await applyClusters({ db, clusters: result.clusters, hashesToStore: [] });
  assert.deepEqual(out.hidden, []);
  assert.equal(out.skipped.length, 2);

  state.links = [];
  state.deleted = new Set([id(1)]);
  const gone = await applyClusters({ db, clusters: result.clusters, hashesToStore: [] });
  assert.deepEqual(gone.hidden, []);
  assert.match(gone.skipped[0].why, /keeper/);
});

test('a photo that cannot be read is listed, not guessed', async () => {
  await setup();
  const db = fakeDb(state);
  const loaded = await loadPhotos(db);
  const result = await analyze({ photos: loaded.photos, readOriginal: async (k) => (k === 'k/small' ? Promise.reject(new Error('NoSuchKey')) : files[k]) });
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].id, id(2));
  assert.equal(copiesToHide(result.clusters), 1); // only the exact copy
});

test('burst chain: a copy that matches another copy but not the keeper is not hidden', async () => {
  const strip = async (w, h, side) => {
    const { data, info } = await sharp(await scene(1600, 1200)).resize(w, h).raw().toBuffer({ resolveWithObject: true });
    const from = side === 'left' ? 0 : Math.floor(info.width * 0.7);
    const to = side === 'left' ? Math.floor(info.width * 0.3) : info.width;
    for (let y = 0; y < info.height; y++) for (let x = from; x < to; x++) for (let c = 0; c < 3; c++) data[(y * info.width + x) * 3 + c] = Math.min(255, data[(y * info.width + x) * 3 + c] + 22);
    return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  };
  const plain = await sharp(await scene(1600, 1200)).resize(640, 480).jpeg({ quality: 60 }).toBuffer();
  files = { 'k/keeper': await strip(1600, 1200, 'left'), 'k/mid': plain, 'k/far': await strip(640, 480, 'right') };
  const row = async (n, key) => {
    const data = files[key];
    const meta = await sharp(data).metadata();
    const f = await computeFeatures(data, meta.width, meta.height);
    return { id: id(n), storage_key: key, size_bytes: String(data.length), captured_at: '2026-11-01T10:00:00Z', created_at: `2026-11-0${n}T10:00:00Z`, content_sha256: null, width: meta.width, height: meta.height, phash: f.phash };
  };
  state = { photos: [await row(1, 'k/keeper'), await row(2, 'k/mid'), await row(3, 'k/far')], links: [] };
  const { result } = await dry();
  assert.equal(result.clusters.length, 1);
  assert.equal(result.clusters[0].plan.keeperId, id(1));
  assert.deepEqual(result.clusters[0].plan.losers.map((l) => l.id), [id(2)]);
});

test('the run log is written before each cluster, so --revert works after a crash', async () => {
  await setup();
  const { db, result } = await dry();
  const saved = [];
  const crashing = { ...db, query: async (sql, p) => { if (/^INSERT INTO asset_dup_links/.test(sql.replace(/\s+/g, ' ').trim())) throw new Error('boom'); return db.query(sql, p); } };
  await assert.rejects(applyClusters({ db: crashing, clusters: result.clusters, hashesToStore: [], onProgress: ({ hidden }) => saved.push([...hidden]) }), /boom/);
  assert.ok(saved.length >= 1);
  assert.ok(saved.at(-1).length >= 1); // the ids were listed before the write that crashed
});
