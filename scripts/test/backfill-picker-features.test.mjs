import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfill } from '../lib/backfill-picker-features.mjs';

const ids = ['1', '2', '3', '4', '5'].map((n) => `0000000${n}-0000-0000-0000-000000000000`);
// A fake database: the query returns photos after $1, up to $2, that have no features row yet.
const mkDb = (done = new Set()) => ({
  query: async (_sql, [after, size]) => ({ rows: ids.filter((id) => id > after && !done.has(id)).slice(0, size).map((id) => ({ id, storage_key: `assets/${id}.jpg` })) }),
});

test('dry run lists photos and computes nothing', async () => {
  const r = await backfill({ db: mkDb(), compute: async () => { throw new Error('must not compute'); }, batchSize: 2 });
  assert.equal(r.found, 5);
  assert.equal(r.done, 0);
});

test('apply computes each photo without features once, across batches', async () => {
  const seen = [];
  const r = await backfill({ db: mkDb(new Set([ids[2]])), compute: async (a) => seen.push(a.id), batchSize: 2, apply: true });
  assert.equal(r.done, 4);
  assert.ok(!seen.includes(ids[2]));
});

test('a failing photo is counted and the rest go on; max stops early', async () => {
  const r = await backfill({ db: mkDb(), compute: async (a) => (a.id === ids[1] ? Promise.reject(new Error('boom')) : undefined), apply: true });
  assert.equal(r.failed, 1);
  assert.equal(r.done, 4);
  const m = await backfill({ db: mkDb(), compute: async () => {}, apply: true, max: 2 });
  assert.equal(m.found, 2);
});
