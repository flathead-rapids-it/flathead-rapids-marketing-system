// The backfill on a real (in-memory) Postgres with the Studio's REAL migrations. Scans are fakes that write the spend ledger like the
// real ones do. Made-up assets only. No AWS call, no spend.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { backfill, counts, dryRun, decisionStatus, recordDecision, status, undoSince, PHOTO_WORST_USD, VIDEO_WORST_USD, MAX_FAILURES_IN_ROW } from '../lib/backfill-faces.mjs';

const MIG = join(import.meta.dirname, '../../services/06-asset-studio/src/db/migrations');
let pg;
let db;
const q = (sql, p = []) => pg.query(sql, p);

before(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE media_assets (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), media_type TEXT NOT NULL DEFAULT 'photo', status TEXT NOT NULL DEFAULT 'active', storage_key TEXT NOT NULL DEFAULT 'k', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  for (const f of readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) await pg.exec(readFileSync(join(MIG, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  db = { query: (sql, p) => pg.query(sql, p) };
}, { timeout: 120000 });

beforeEach(async () => {
  for (const t of ['face_scans', 'face_spend', 'face_flags', 'face_detections', 'face_group_person', 'asset_dup_links', 'media_assets']) await pg.exec(`DELETE FROM ${t}`);
});

const asset = async (kind = 'photo', o = {}) => {
  const id = o.id ?? randomUUID();
  await q('INSERT INTO media_assets (id, media_type, status) VALUES ($1, $2, $3)', [id, kind, o.status ?? 'active']);
  return id;
};
const openGate = () => recordDecision(db, 'accept', 'Test Owner');
const flag = (k, v) => q('INSERT INTO face_flags (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [k, v]);
/** A fake scan: writes a scanned row and the spend like the real one (reserve, then settle to the real calls). */
const fakeScan = (calls = 3, log = []) => async (a, { tag }) => {
  log.push(a.id);
  await q("INSERT INTO face_scans (asset_id, face_count, status, calls, scanned_at) VALUES ($1, 1, 'scanned', $2, NOW())", [a.id, calls]);
  await q("INSERT INTO face_spend (month, asset_id, kind, usd, calls, tag) VALUES ($1, $2, 'reserve', $3, 51, $4)", [new Date().toISOString().slice(0, 7), a.id, PHOTO_WORST_USD, tag]);
  await q("INSERT INTO face_spend (month, asset_id, kind, usd, calls, tag) VALUES ($1, $2, 'settle', $3, $4, $5)", [new Date().toISOString().slice(0, 7), a.id, calls * 0.001 - PHOTO_WORST_USD, calls - 51, tag]);
  return { status: 'scanned', faces: 1, created: 1, calls };
};
const never = async () => { throw new Error('must not scan'); };
const run = (o = {}) => backfill({ db, scan: fakeScan(), scanVideo: fakeScan(), budget: 1, rate: 1000, wait: async () => {}, ...o });

test('dry run counts, prices photos and videos, calls and writes nothing, and works without a recorded decision', async () => {
  for (let i = 0; i < 4; i++) await asset('photo');
  const dup = await asset('photo');
  await q("INSERT INTO asset_dup_links (asset_id, keeper_id, cluster_id, kind, state, reason) VALUES ($1, $2, $3, 'near', 'hidden', 'x')", [dup, randomUUID(), randomUUID()]);
  await asset('photo', { status: 'deleted' });
  await asset('video');
  await asset('video');
  const lines = [];
  const sheet = await dryRun({ db, media: 'both', monthlyCap: 20, log: (t) => lines.push(t) });
  assert.equal(sheet.counts.photo.active, 5);
  assert.equal(sheet.counts.photo.hidden_dups, 1);
  assert.equal(sheet.photos, 4);
  assert.equal(sheet.videos, 2);
  assert.ok(Math.abs(sheet.photoUsd[1].usd - 4 * 5.5 * 0.001) < 1e-9); // 4.5 faces: 5.5 calls a photo
  assert.ok(Math.abs(sheet.videoWorst - 2 * VIDEO_WORST_USD) < 1e-9);
  assert.equal(sheet.gate.ok, false);
  const text = lines.join('\n');
  assert.match(text, /nothing was scanned, nothing was written/);
  assert.match(text, /NO \(a real run is refused\)/);
  assert.match(text, /4 to scan/);
  assert.equal((await q('SELECT COUNT(*) AS n FROM face_scans')).rows[0].n, 0);
  assert.equal((await q('SELECT COUNT(*) AS n FROM face_spend')).rows[0].n, 0);
});

test('a real run is refused, before anything is scanned, unless the owner recorded accept', async () => {
  await asset();
  await assert.rejects(() => run({ scan: never }), /not recorded the decision/);
  await recordDecision(db, 'optout', 'Test Owner');
  await assert.rejects(() => run({ scan: never }), /not recorded the decision/);
  assert.equal((await decisionStatus(db)).ok, false);
  assert.equal((await decisionStatus(db)).decision, 'optout');
  await assert.rejects(() => recordDecision(db, 'maybe', 'X'), /must be one of/);
  await assert.rejects(() => recordDecision(db, 'accept', ' '), /name/);
  await openGate();
  const g = await decisionStatus(db);
  assert.deepEqual(g, { ok: true, decision: 'accept', by: 'Test Owner', at: g.at });
  assert.ok(g.at);
});

test('a real run needs a budget, refuses when scanning or videos are off, or the monthly cap has no room', async () => {
  await openGate();
  await asset();
  await assert.rejects(() => run({ budget: undefined }), /needs --budget/);
  await assert.rejects(() => run({ budget: 0 }), /needs --budget/);
  await flag('scan_enabled', 'false');
  await assert.rejects(() => run({ scan: never }), /switched off/);
  await flag('scan_enabled', 'true');
  await assert.rejects(() => run({ scan: never, media: 'videos' }), /videos are switched off/);
  await assert.rejects(() => run({ scan: never, monthlyCap: 0.01 }), /monthly cap/);
});

test('scans each unscanned photo once, skips hidden duplicates and deleted photos, and reads the spend back from the ledger', async () => {
  await openGate();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await asset());
  const dup = await asset();
  await q("INSERT INTO asset_dup_links (asset_id, keeper_id, cluster_id, kind, state, reason) VALUES ($1, $2, $3, 'near', 'hidden', 'x')", [dup, ids[0], randomUUID()]);
  const gone = await asset('photo', { status: 'deleted' });
  const seen = [];
  const r = await run({ scan: fakeScan(3, seen), batchSize: 2 });
  assert.equal(r.scanned, 5);
  assert.deepEqual(new Set(seen), new Set(ids));
  assert.ok(!seen.includes(dup) && !seen.includes(gone));
  assert.ok(Math.abs(r.spent - 5 * 0.003) < 1e-9);
  assert.equal(r.stopped, null);
});

test('resumable: a second run scans only what is left, and a stopped run says so', async () => {
  await openGate();
  for (let i = 0; i < 6; i++) await asset();
  const seen = [];
  const first = await run({ scan: fakeScan(3, seen), max: 2 });
  assert.equal(first.looked, 2);
  const second = await run({ scan: fakeScan(3, seen) });
  assert.equal(second.scanned, 4);
  assert.equal(new Set(seen).size, 6); // nobody twice
  const third = await run({ scan: never });
  assert.equal(third.looked, 0);
});

test('stops before a scan that could pass the run budget, and says what it spent', async () => {
  await openGate();
  for (let i = 0; i < 10; i++) await asset();
  const r = await run({ scan: fakeScan(40), budget: 0.15 }); // 40 calls = $0.04 a photo; one more could reserve $0.051
  assert.match(r.stopped, /run budget/);
  assert.ok(r.spent <= 0.15 && r.scanned >= 2 && r.scanned < 10);
});

test('stops when the monthly cap is reached, or scanning is switched off during the run', async () => {
  await openGate();
  for (let i = 0; i < 4; i++) await asset();
  let n = 0;
  const r = await run({ scan: async (a, o) => (++n > 1 ? { status: 'budget_paused', reason: 'monthly_cap', faces: 0, created: 0, calls: 0 } : fakeScan()(a, o)) });
  assert.equal(r.scanned, 1);
  assert.match(r.stopped, /monthly cap/);
  const off = await run({ scan: async () => ({ status: 'skipped', reason: 'disabled', faces: 0, created: 0, calls: 0 }) });
  assert.match(off.stopped, /switched off/);
});

test('failures are counted with the error NAME only, and 5 in a row stop the run', async () => {
  await openGate();
  for (let i = 0; i < 10; i++) await asset();
  const lines = [];
  const r = await run({ scan: async () => { throw Object.assign(new Error('secret request body'), { name: 'ThrottlingException' }); }, log: (l) => lines.push(l) });
  assert.equal(r.failed, MAX_FAILURES_IN_ROW);
  assert.match(r.stopped, /failures in a row/);
  assert.ok(lines.every((l) => !l.includes('secret')));
  assert.ok(lines.some((l) => l.includes('ThrottlingException')));
});

test('is rate limited: it waits between assets', async () => {
  await openGate();
  for (let i = 0; i < 3; i++) await asset();
  const waits = [];
  let t = 0;
  await run({ rate: 2, now: () => t, wait: async (ms) => waits.push(ms) });
  assert.deepEqual(waits, [500, 500, 500]);
});

test('videos go to the video scan, and only with the video switch on', async () => {
  await openGate();
  await flag('video_enabled', 'true');
  await asset('photo');
  const v = await asset('video');
  const seen = [];
  const r = await run({ media: 'both', scanVideo: fakeScan(33, seen), budget: 5 });
  assert.equal(r.scanned, 2);
  assert.deepEqual(seen, [v]);
});

test('status shows progress and the month, and one run by its tag', async () => {
  for (let i = 0; i < 4; i++) await asset();
  await q("INSERT INTO face_scans (asset_id, face_count, status) SELECT id, 0, 'scanned' FROM media_assets LIMIT 2");
  await q("INSERT INTO face_spend (month, kind, usd, calls, tag) VALUES ($1, 'settle', 0.5, 0, 'r1')", [new Date().toISOString().slice(0, 7)]);
  const lines = [];
  const s = await status({ db, monthlyCap: 20, tag: 'r1', log: (l) => lines.push(l) });
  assert.equal(s.counts.photo.scanned, 2);
  assert.equal(s.counts.photo.todo, 2);
  assert.equal(s.run, 0.5);
  assert.match(lines.join('\n'), /Photos scanned 2 of 4 \(50%\)/);
  assert.match(lines.join('\n'), /This run: \$0\.50/);
});

test('undo lists first, refuses staff-named groups, then removes the faces and lets the photos be scanned again', async () => {
  const a = await asset();
  const b = await asset();
  const old = await asset();
  await q("INSERT INTO face_scans (asset_id, face_count, status, scanned_at) VALUES ($1, 1, 'scanned', NOW()), ($2, 1, 'scanned', NOW()), ($3, 1, 'scanned', NOW() - INTERVAL '5 days')", [a, b, old]);
  const g = randomUUID();
  await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, 'x', '{}')", [g, a]);
  const since = new Date(Date.now() - 3600_000).toISOString();
  const removed = [];
  const dry = await undoSince({ db, since, remove: async (id) => removed.push(id) });
  assert.deepEqual(dry, { assets: 2, named_groups: 0, removed: 0 });
  assert.equal(removed.length, 0);
  await q("INSERT INTO face_group_person (face_id, person_id, linked_by) VALUES ($1, $2, 'u')", [g, randomUUID()]);
  await assert.rejects(() => undoSince({ db, since, remove: async () => {}, apply: true }), /attached to a person/);
  assert.equal((await q('SELECT COUNT(*) AS n FROM face_scans')).rows[0].n, 3);
  await q('UPDATE face_group_person SET valid_to = NOW()');
  const done = await undoSince({ db, since, remove: async (id) => removed.push(id), apply: true });
  assert.equal(done.removed, 2);
  assert.deepEqual(new Set(removed), new Set([a, b]));
  assert.deepEqual((await q('SELECT asset_id FROM face_scans')).rows.map((r) => r.asset_id), [old]); // the old one was not in the run
  await assert.rejects(() => undoSince({ db, since: 'nope', remove: async () => {} }), /must be a date/);
});

test('counts sees every state a scan row can be in', async () => {
  const states = ['scanned', 'failed', 'queued', 'budget_paused', 'skipped', 'scanning'];
  for (const s of states) {
    const id = await asset();
    await q('INSERT INTO face_scans (asset_id, face_count, status) VALUES ($1, 0, $2)', [id, s]);
  }
  await asset();
  const c = (await counts(db)).photo;
  assert.deepEqual(c, { active: 7, hidden_dups: 0, todo: 1, scanned: 1, failed: 1, waiting: 3, skipped: 1 });
});
