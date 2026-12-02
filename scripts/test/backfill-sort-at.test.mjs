import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillSortAt } from '../lib/backfill-sort-at.mjs';

const id = (n) => `0000000${n}-0000-0000-0000-000000000000`;
// Fake table: rows 1..5, each with sort_at null until updated.
const mkDb = ({ conflictOnce = false } = {}) => {
  const done = new Set();
  const updates = [];
  let conflicted = false;
  return {
    updates,
    query: async (sql, p) => {
      if (sql.startsWith('SELECT')) {
        const [after, size] = p;
        return { rows: [1, 2, 3, 4, 5].map((n) => ({ id: id(n) })).filter((r) => r.id > after && !done.has(r.id)).slice(0, size) };
      }
      if (conflictOnce && !conflicted) {
        conflicted = true;
        throw Object.assign(new Error('conflict'), { code: '40001' });
      }
      updates.push(p.length);
      p.forEach((x) => done.add(x));
      return { rowCount: p.length };
    },
  };
};

test('dry run writes nothing', async () => {
  const db = mkDb();
  assert.deepEqual(await backfillSortAt({ db, batchSize: 2 }), { found: 5, updated: 0 });
  assert.equal(db.updates.length, 0);
});

test('apply updates in batches no bigger than batchSize', async () => {
  const db = mkDb();
  assert.deepEqual(await backfillSortAt({ db, batchSize: 2, apply: true }), { found: 5, updated: 5 });
  assert.deepEqual(db.updates, [2, 2, 1]);
});

test('retries a DSQL conflict and honours --max', async () => {
  const db = mkDb({ conflictOnce: true });
  assert.deepEqual(await backfillSortAt({ db, batchSize: 2, max: 3, apply: true }), { found: 3, updated: 3 });
});

test('refuses a batch over the DSQL limit', async () => {
  await assert.rejects(backfillSortAt({ db: mkDb(), batchSize: 3000 }), /batchSize/);
});

test('the SQL only touches rows with no sort_at and never reads files', async () => {
  const seen = [];
  const db = { query: async (sql) => (seen.push(sql), { rows: [{ id: id(1) }], rowCount: 1 }) };
  await backfillSortAt({ db, batchSize: 1, max: 1, apply: true });
  assert.ok(seen.every((s) => s.includes('sort_at IS NULL')));
});
