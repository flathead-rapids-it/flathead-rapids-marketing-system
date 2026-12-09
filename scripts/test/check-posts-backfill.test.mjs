// Runs the real planner migrations 001-006 on an in-memory Postgres and checks the posts backfill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, findMigrations, lintForDsql } from '../lib/migrate.mjs';
import { readFileSync } from 'node:fs';
import { checkPostsBackfill } from '../lib/check-posts-backfill.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const planner = findMigrations(root).filter((m) => m.service === '07-campaign-planner');
const U = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const C1 = '11111111-1111-1111-1111-111111111111';
const C2 = '22222222-2222-2222-2222-222222222222';
const V1 = '33333333-3333-3333-3333-333333333333';
const R1 = '44444444-4444-4444-4444-444444444444';

const plain = (pg) => ({ run: (sql) => pg.exec(sql), query: (sql, params) => pg.query(sql, params) });

async function setup() {
  const pg = new PGlite();
  const db = plain(pg);
  // Legacy rows exist BEFORE 005 and 006 run, as on the live database.
  const before = planner.filter((m) => /^00[1-4]_/.test(m.file));
  await applyMigrations(db, before, { dialect: 'postgres' });
  const camp = (id, name, kind, status) =>
    pg.query(
      `INSERT INTO campaigns (id, name, objective, status, media_type, flight_start, flight_end, goal_metric, goal_value, caption, targets, created_by, post_kind)
       VALUES ($1, $2, 'awareness', $3, 'free', '2026-01-01', '2026-02-01', 'reach', 100, 'Hello', '["facebook","instagram"]', $4, $5)`,
      [id, name, status, U, kind],
    );
  await camp(C1, 'Photos', null, 'approved');
  await camp(C2, 'Reel', 'reel', 'posted');
  await pg.query(`INSERT INTO campaign_assets (campaign_id, asset_variant_id, caption, added_by) VALUES ($1, $2, 'c', $3)`, [C1, V1, U]);
  await pg.query(`INSERT INTO campaign_reels (campaign_id, render_id, added_by) VALUES ($1, $2, $3)`, [C2, R1, U]);
  await pg.query(`INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, scheduled_by, state) VALUES ($1, 'facebook', '2026-03-01T10:00:00Z', $2, 'firing')`, [C1, U]);
  const rest = planner.filter((m) => !/^00[1-4]_/.test(m.file));
  await applyMigrations(db, rest, { dialect: 'postgres' });
  return { pg, db };
}

test('005 and 006 pass the DSQL lint', () => {
  for (const m of planner.filter((x) => /^00[56]_/.test(x.file))) assert.deepEqual(lintForDsql(readFileSync(m.path, 'utf8')), [], m.file);
});

test('backfill copies every row, legacy post id = campaign id, and the check passes', async () => {
  const { pg, db } = await setup();
  const r = await checkPostsBackfill({ db });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.fromEntries(Object.entries(r.tables).map(([k, v]) => [k, v.legacy])), { posts: 2, assets: 1, reels: 1, schedules: 1 });
  const { rows } = await pg.query('SELECT id, kind, state FROM campaign_posts ORDER BY id');
  assert.deepEqual(rows, [{ id: C1, kind: 'image', state: 'ready' }, { id: C2, kind: 'reel', state: 'posted' }]);
  // the in-flight legacy schedule keeps its state in the copy
  assert.equal((await pg.query(`SELECT state FROM campaign_post_schedules WHERE post_id = $1`, [C1])).rows[0].state, 'firing');
});

test('running 006 again is idempotent: same counts, same hashes, old rows untouched', async () => {
  const { pg, db } = await setup();
  const count = async () => (await pg.query(`SELECT (SELECT count(*) FROM campaign_posts)::int p, (SELECT count(*) FROM campaign_post_assets)::int a, (SELECT count(*) FROM campaign_post_reels)::int r, (SELECT count(*) FROM campaign_post_schedules)::int s, (SELECT count(*) FROM campaigns)::int c`)).rows[0];
  const first = await count();
  await db.run(readFileSync(planner.find((m) => m.file.startsWith('006_')).path, 'utf8'));
  assert.deepEqual(await count(), first);
  assert.equal((await checkPostsBackfill({ db })).ok, true);
});

test('the check reports a missing copy and a changed copy', async () => {
  const { pg, db } = await setup();
  await pg.query('DELETE FROM campaign_post_reels WHERE post_id = $1', [C2]);
  await pg.query(`UPDATE campaign_posts SET caption = 'edited' WHERE id = $1`, [C1]);
  const r = await checkPostsBackfill({ db });
  assert.equal(r.ok, false);
  assert.equal(r.tables.reels.missing, 1);
  assert.equal(r.tables.posts.differ, 1);
});

test('the schedule copy is a snapshot: a difference is reported but does not fail the check', async () => {
  const { pg, db } = await setup();
  await pg.query(`UPDATE campaign_post_schedules SET state = 'done' WHERE post_id = $1`, [C1]);
  const r = await checkPostsBackfill({ db });
  assert.equal(r.ok, true);
  assert.equal(r.tables.schedules.differ, 1);
  assert.equal(r.tables.schedules.informational, true);
});

test('a post added after the backfill is not an error', async () => {
  const { pg, db } = await setup();
  await pg.query(`INSERT INTO campaign_posts (id, campaign_id, kind, created_by) VALUES ('55555555-5555-5555-5555-555555555555', $1, 'reel', $2)`, [C1, U]);
  assert.equal((await checkPostsBackfill({ db })).ok, true);
});
