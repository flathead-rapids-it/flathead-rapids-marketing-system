import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfill } from '../lib/backfill-thumbs.mjs';

// A fake database holding 5 photos; the query returns those after $1, up to $2, that have no thumb yet.
const mkDb = (thumbs = new Set()) => {
  const all = ['1', '2', '3', '4', '5'].map((n) => ({ id: `0000000${n}-0000-0000-0000-000000000000`, storage_key: `assets/${n}.jpg` }));
  const seen = [];
  return {
    seen,
    query: async (sql, [after, size]) => {
      seen.push(sql);
      return { rows: all.filter((r) => r.id > after && !thumbs.has(r.id)).slice(0, size) };
    },
  };
};

test('dry run lists photos and writes nothing', async () => {
  const made = [];
  const r = await backfill({ db: mkDb(), readOriginal: async () => { throw new Error('must not read'); }, makeThumb: async (id) => made.push(id), batchSize: 2 });
  assert.deepEqual(r, { found: 5, made: 0, failed: 0 });
  assert.equal(made.length, 0);
});

test('apply makes one thumb per photo across batches, and skips ones that have a thumb', async () => {
  const made = [];
  const skip = new Set(['00000003-0000-0000-0000-000000000000']);
  const r = await backfill({ db: mkDb(skip), readOriginal: async (k) => Buffer.from(k), makeThumb: async (id) => made.push(id), batchSize: 2, apply: true });
  assert.deepEqual(r, { found: 4, made: 4, failed: 0 });
  assert.ok(!made.includes('00000003-0000-0000-0000-000000000000'));
});

test('--max stops early; one failure does not stop the rest', async () => {
  let n = 0;
  const r = await backfill({ db: mkDb(), readOriginal: async () => Buffer.alloc(1), makeThumb: async () => { if (++n === 1) throw new Error('bad image'); }, batchSize: 2, max: 3, apply: true });
  assert.deepEqual(r, { found: 3, made: 2, failed: 1 });
});

test('only touches photos and never post images or Rekognition', async () => {
  const db = mkDb();
  await backfill({ db, readOriginal: async () => Buffer.alloc(1), makeThumb: async () => {}, apply: true });
  assert.ok(db.seen.every((s) => /media_type = 'photo'/.test(s) && !/asset_variants/.test(s)));
});
