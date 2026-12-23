#!/usr/bin/env node
// Runs the face code's locking against a REAL Aurora DSQL cluster (the unit tests run on Postgres, which queues transactions and so
// never shows a write conflict; review of rounds 1 and 2, "tests that do not prove what they claim").
//
//   npm run build   (the asset-studio and db packages)
//   node scripts/dsql-faces-smoke.mjs <cluster-endpoint> [region]
//
// Needs an AWS session (aws login) and the face migrations applied. Writes clearly marked test rows (made-up ids, month 2099-01) and
// removes them again. Use it on staging. No Rekognition call, no S3 call, no spend.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [endpoint, regionArg] = process.argv.slice(2);
if (!endpoint) {
  console.error('Usage: node scripts/dsql-faces-smoke.mjs <cluster-endpoint> [region]');
  process.exit(2);
}
const region = regionArg ?? endpoint.match(/\.dsql(?:-[a-z0-9]+)?\.([a-z0-9-]+)\.on\.aws$/)?.[1];
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(import.meta.url);
const { createDb } = req(join(root, 'packages', 'db', 'dist', 'index.js'));
const studio = (f) => req(join(root, 'services', '06-asset-studio', 'dist', f));
const { attachPerson, detachPerson } = studio('face-ops.js');
const { reserve, monthSpend } = studio('face-spend.js');

const db = createDb({ DSQL_ENDPOINT: endpoint, AWS_REGION: region, DB_POOL_MAX: '8' });
const groups = [];
const results = [];
const MONTH = '2099-01';
const who = (n) => ({ oid: `smoke-${n}`, name: 'Smoke Test' });

async function check(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (err) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${String(err.message).split('\n')[0]}`);
  }
}
async function newGroup() {
  const id = randomUUID();
  groups.push(id);
  await db.query('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [id, `faces/${id}.jpg`]);
  return id;
}

try {
  await check('two transactions that write the same faces row: one commit fails with 40001 and the whole body runs again', async () => {
    const id = await newGroup();
    let starts = 0;
    let arrived = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    const run = () =>
      db.transaction(async (tx) => {
        starts++;
        await tx.query('UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1', [id]);
        if (starts <= 2) {
          arrived++;
          if (arrived === 2) release();
          await gate; // both have written before either commits
        }
      });
    await Promise.all([run(), run()]);
    assert.equal(starts, 3, `expected one retry (3 starts), got ${starts}`);
    const { rows } = await db.query('SELECT link_version FROM faces WHERE face_id = $1', [id]);
    assert.equal(rows[0].link_version, 2); // both updates landed, one after the other
  });

  await check('two attaches to one group at once: exactly one wins, the other is told ALREADY_LINKED', async () => {
    const id = await newGroup();
    const deps = { db, s3: {}, bucket: 'x' };
    const [a, b] = await Promise.all([attachPerson(deps, id, randomUUID(), who(1)), attachPerson(deps, id, randomUUID(), who(2))]);
    const wins = [a, b].filter((r) => !r.error);
    assert.equal(wins.length, 1, JSON.stringify([a, b]));
    assert.equal([a, b].find((r) => r.error).error, 'ALREADY_LINKED');
    const { rows } = await db.query('SELECT COUNT(*) AS n FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL', [id]);
    assert.equal(Number(rows[0].n), 1);
  });

  await check('attach and detach at once never leave two open links', async () => {
    const id = await newGroup();
    const deps = { db, s3: {}, bucket: 'x' };
    await attachPerson(deps, id, randomUUID(), who(3));
    await Promise.all([detachPerson(deps, id, who(4)), attachPerson(deps, id, randomUUID(), who(5))]);
    const { rows } = await db.query('SELECT COUNT(*) AS n FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL', [id]);
    assert.ok(Number(rows[0].n) <= 1, `open links: ${rows[0].n}`);
  });

  await check('six reservations at once with room for one: exactly one passes the cap', async () => {
    const results6 = await Promise.all(Array.from({ length: 6 }, () => reserve(db, randomUUID(), 0.051, 51, { month: MONTH, cap: 0.1, tag: 'smoke' })));
    assert.equal(results6.filter(Boolean).length, 1);
    assert.ok(Math.abs((await monthSpend(db, MONTH)) - 0.051) < 1e-6);
  });
} finally {
  for (const id of groups) {
    const { rows } = await db.query('SELECT DISTINCT op_id FROM face_op_groups WHERE face_id = $1', [id]).catch(() => ({ rows: [] }));
    for (const r of rows) await db.query('DELETE FROM face_ops WHERE id = $1', [r.op_id]).catch(() => {});
    await db.query('DELETE FROM face_op_groups WHERE face_id = $1', [id]).catch(() => {});
    await db.query('DELETE FROM face_group_person WHERE face_id = $1', [id]).catch(() => {});
    await db.query('DELETE FROM faces WHERE face_id = $1', [id]).catch(() => {});
  }
  await db.query('DELETE FROM face_spend WHERE month = $1', [MONTH]).catch(() => {});
  await db.query("DELETE FROM face_flags WHERE key = 'spend_lock' AND value = '0'").catch(() => {}); // the lock row itself stays: it is shared
  await db.end();
}
const bad = results.filter((x) => !x).length;
console.log(bad ? `\n${bad} check(s) failed` : `\nAll ${results.length} checks passed on real DSQL`);
process.exit(bad ? 1 : 0);
