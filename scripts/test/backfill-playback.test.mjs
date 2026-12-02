import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfill, syntheticEvent } from '../lib/backfill-playback.mjs';

const mkDb = (done = new Set()) => {
  const all = ['1', '2', '3', '4', '5'].map((n) => ({ id: `0000000${n}-0000-0000-0000-000000000000`, storage_key: `assets/${n}.mov`, size_bytes: 10 }));
  const seen = [];
  return {
    seen,
    query: async (sql, [after, size]) => {
      seen.push(sql);
      return { rows: all.filter((r) => r.id > after && !done.has(r.id)).slice(0, size) };
    },
  };
};

test('dry run lists videos and calls nothing', async () => {
  const lines = [];
  const r = await backfill({ db: mkDb(), invoke: async () => { throw new Error('must not invoke'); }, batchSize: 2, log: (l) => lines.push(l) });
  assert.deepEqual(r, { found: 5, made: 0, failed: 0 });
  assert.match(lines[0], /would make playback\/00000001-0000-0000-0000-000000000000\.mp4/);
});

test('apply invokes once per video across batches and skips videos that have a copy', async () => {
  const called = [];
  const done = new Set(['00000003-0000-0000-0000-000000000000']);
  const r = await backfill({ db: mkDb(done), invoke: async (id) => { called.push(id); return 'remux'; }, batchSize: 2, apply: true });
  assert.deepEqual(r, { found: 4, made: 4, failed: 0 });
  assert.ok(!called.includes('00000003-0000-0000-0000-000000000000'));
});

test('--max stops early; one failure does not stop the rest', async () => {
  let n = 0;
  const r = await backfill({ db: mkDb(), invoke: async () => { if (++n === 1) throw new Error('bad video'); return 'remux'; }, batchSize: 2, max: 3, apply: true });
  assert.deepEqual(r, { found: 3, made: 2, failed: 1 });
});

test('only looks at active videos, and sends the catalog event shape', async () => {
  const db = mkDb();
  await backfill({ db, invoke: async () => 'remux', apply: true });
  assert.ok(db.seen.every((s) => /media_type = 'video'/.test(s) && /status = 'active'/.test(s)));
  assert.deepEqual(syntheticEvent('x'), { 'detail-type': 'catalog.asset.created', source: 'frys.catalog', detail: { asset_id: 'x', media_type: 'video' } });
});
