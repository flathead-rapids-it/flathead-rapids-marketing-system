import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfill, HARD_BUDGET_USD } from '../lib/backfill-faces.mjs';

const ids = ['1', '2', '3', '4', '5'].map((n) => `0000000${n}-0000-0000-0000-000000000000`);
// A fake database: the query returns photos after $1, up to $2, that have no face_scans row yet.
const mkDb = (scanned = new Set()) => ({
  query: async (_sql, [after, size]) => ({ rows: ids.filter((id) => id > after && !scanned.has(id)).slice(0, size).map((id) => ({ id, storage_key: `assets/${id}.jpg` })) }),
});
const ok = (calls = 2) => async () => ({ status: 'scanned', faces: 1, created: 1, calls });

test('dry run lists photos and scans nothing', async () => {
  const r = await backfill({ db: mkDb(), scan: async () => { throw new Error('must not scan'); }, batchSize: 2 });
  assert.equal(r.found, 5);
  assert.equal(r.scanned, 0);
});

test('apply scans each unscanned photo once across batches and adds up the calls', async () => {
  const seen = [];
  const skip = new Set([ids[2]]);
  const r = await backfill({ db: mkDb(skip), scan: async (a) => (seen.push(a.id), ok()()), batchSize: 2, apply: true });
  assert.equal(r.scanned, 4);
  assert.ok(!seen.includes(ids[2]));
  assert.equal(r.calls, 8);
  assert.ok(Math.abs(r.spent - 0.008) < 1e-9);
});

test('a failing photo is counted and the rest go on', async () => {
  const r = await backfill({ db: mkDb(), scan: async (a) => (a.id === ids[1] ? Promise.reject(new Error('boom')) : ok()()), apply: true });
  assert.equal(r.failed, 1);
  assert.equal(r.scanned, 4);
});

test('stops before the next photo when the budget is reached, and never allows more than the hard cap', async () => {
  // 3000 calls per photo = $3 each: after two photos $6 is spent; the budget argument 100 is cut to the hard cap.
  const r = await backfill({ db: mkDb(), scan: ok(3000), budget: 100, apply: true });
  assert.equal(r.scanned, 2);
  assert.match(r.stopped, new RegExp(`\\$${HARD_BUDGET_USD}`));
});

test('stops at once when a scan says the monthly cap is reached or scanning is off (no walk through the whole Library)', async () => {
  const seen = [];
  const r = await backfill({ db: mkDb(), scan: async (a) => (seen.push(a.id), seen.length === 2 ? { status: 'budget_paused', faces: 0, created: 0, calls: 0, reason: 'monthly_cap' } : ok()()), apply: true });
  assert.equal(seen.length, 2);
  assert.match(r.stopped, /monthly cap/);
  const off = await backfill({ db: mkDb(), scan: async () => ({ status: 'skipped', faces: 0, created: 0, calls: 0, reason: 'disabled' }), apply: true });
  assert.match(off.stopped, /switched off/);
});
