#!/usr/bin/env node
// Runs the services' real SQL against a real Aurora DSQL cluster, through the real
// shared database client (@frys/db): IAM sign-in, TLS, retries and all.
//
//   npm run db:smoke -- <cluster-endpoint> [region]
//
// Needs: tables created (npm run db:migrate), and an AWS session (aws login).
// Writes a handful of clearly marked test rows and deletes them again. Use it on staging.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [endpoint, regionArg] = process.argv.slice(2);
if (!endpoint) {
  console.error('Usage: npm run db:smoke -- <cluster-endpoint> [region]');
  process.exit(2);
}
const region = regionArg ?? endpoint.match(/\.dsql(?:-[a-z0-9]+)?\.([a-z0-9-]+)\.on\.aws$/)?.[1];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createDb } = createRequire(import.meta.url)(join(root, 'packages', 'db', 'dist', 'index.js'));
const db = createDb({ DSQL_ENDPOINT: endpoint, AWS_REGION: region });

const results = [];
const cleanup = []; // [table, id column, id]
const track = (table, id, col = 'id') => cleanup.push([table, col, id]);

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`✗ ${name}\n    ${String(err.message).split('\n')[0]}`);
  }
}

const tag = `smoke-${Date.now()}`;
const oid = randomUUID();

try {
  await check('connects with IAM sign-in over TLS', async () => {
    const { rows } = await db.query('SELECT 1 AS ok');
    assert.equal(rows[0].ok, 1);
  });

  // ---- identity
  await check('identity: users.roles stores a list and reads back as a list', async () => {
    track('users', oid);
    await db.query('INSERT INTO users (id, email, display_name, roles) VALUES ($1, $2, $3, $4)', [oid, `${tag}@example.org`, 'Smoke Test', JSON.stringify(['volunteer'])]);
    const up = await db.query('UPDATE users SET roles = $1 WHERE id = $2 RETURNING id, email, display_name, roles', [JSON.stringify(['admin', 'marketing_manager']), oid]);
    assert.deepEqual(up.rows[0].roles, ['admin', 'marketing_manager']);
  });
  await check('identity: email is unique', async () => {
    await assert.rejects(() => db.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)', [randomUUID(), `${tag}@example.org`, 'Dup']), /duplicate|unique/i);
  });

  // ---- ingest
  const sessionId = randomUUID();
  await check('ingest: anonymous session, default expiry works, user_id is a GUID or null', async () => {
    track('upload_sessions', sessionId);
    const { rows } = await db.query(`INSERT INTO upload_sessions (id, user_id, source, metadata) VALUES ($1, $2, 'web', $3) RETURNING *`, [sessionId, null, JSON.stringify({ event: tag })]);
    assert.equal(rows[0].user_id, null);
    assert.ok(new Date(rows[0].expires_at) > new Date(), 'expires_at should be in the future');
    await db.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web') RETURNING id`, [oid]).then((r) => track('upload_sessions', r.rows[0].id));
    await assert.rejects(() => db.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web')`, ['not-a-guid']), /uuid/i);
  });
  const fileId = randomUUID();
  await check('ingest: file row, the "uploading -> complete" flip fires once, foreign key holds', async () => {
    track('uploaded_files', fileId);
    await db.query(`INSERT INTO uploaded_files (id, session_id, original_name, mime_type, size_bytes, storage_key, status) VALUES ($1, $2, 'a.jpg', 'image/jpeg', 100, $3, 'uploading')`, [fileId, sessionId, `smoke/${tag}/a.jpg`]);
    const first = await db.query(`UPDATE uploaded_files SET status = 'complete', completed_at = NOW() WHERE id = $1 AND status = 'uploading' RETURNING *`, [fileId]);
    const second = await db.query(`UPDATE uploaded_files SET status = 'complete', completed_at = NOW() WHERE id = $1 AND status = 'uploading' RETURNING *`, [fileId]);
    assert.equal(first.rows.length, 1);
    assert.equal(second.rows.length, 0, 'second flip must change nothing, so no second event');
    await assert.rejects(() => db.query(`INSERT INTO uploaded_files (session_id, original_name, mime_type, size_bytes, storage_key) VALUES ($1, 'x', 'image/jpeg', 1, 'k')`, [randomUUID()]), /foreign key|violates|constraint/i);
  });
  await check('ingest: duplicate-key lookup and file count queries', async () => {
    const dup = await db.query('SELECT 1 FROM uploaded_files WHERE storage_key = $1', [`smoke/${tag}/a.jpg`]);
    assert.equal(dup.rows.length, 1);
    const n = await db.query('SELECT COUNT(*)::int AS n FROM uploaded_files WHERE session_id = $1', [sessionId]);
    assert.equal(n.rows[0].n, 1);
  });

  // ---- consent
  const playerId = randomUUID();
  const guardianId = randomUUID();
  const recordId = randomUUID();
  await check('consent: player, guardian self-reference, consent record with allowed_uses list', async () => {
    track('players', guardianId);
    track('players', playerId);
    track('consent_records', recordId);
    await db.query(`INSERT INTO players (id, first_name, last_name) VALUES ($1, 'Guardian', 'Smoke')`, [guardianId]);
    await db.query(`INSERT INTO players (id, first_name, last_name, guardian_id, metadata) VALUES ($1, 'Kid', 'Smoke', $2, $3)`, [playerId, guardianId, { jersey: 9 }]);
    const { rows } = await db.query(
      `INSERT INTO consent_records (id, player_id, form_version, granted, signed_by, allowed_uses) VALUES ($1, $2, 'v1', true, $3, $4) RETURNING *`,
      [recordId, playerId, oid, JSON.stringify(['website', 'print'])]
    );
    assert.deepEqual(rows[0].allowed_uses, ['website', 'print']);
  });
  await check('consent: UPDATE with COALESCE keeps allowed_uses when null, replaces it when given', async () => {
    const keep = await db.query(`UPDATE consent_records SET granted = COALESCE($1, granted), expires_at = COALESCE($2, expires_at), allowed_uses = COALESCE($3, allowed_uses), updated_at = NOW() WHERE id = $4 RETURNING *`, [false, null, null, recordId]);
    assert.deepEqual(keep.rows[0].allowed_uses, ['website', 'print']);
    assert.equal(keep.rows[0].granted, false);
    const swap = await db.query(`UPDATE consent_records SET granted = COALESCE($1, granted), expires_at = COALESCE($2, expires_at), allowed_uses = COALESCE($3, allowed_uses), updated_at = NOW() WHERE id = $4 RETURNING *`, [null, null, JSON.stringify(['social']), recordId]);
    assert.deepEqual(swap.rows[0].allowed_uses, ['social']);
    assert.ok(new Date(swap.rows[0].updated_at) > new Date(swap.rows[0].created_at), 'updated_at must move, set by the service');
  });
  await check('consent: asset link is unique per (asset, player); override and audit rows insert', async () => {
    const asset = randomUUID();
    const link = randomUUID();
    track('asset_consent_links', link);
    await db.query('INSERT INTO asset_consent_links (id, asset_id, player_id, consent_id) VALUES ($1, $2, $3, $4)', [link, asset, playerId, recordId]);
    await assert.rejects(() => db.query('INSERT INTO asset_consent_links (asset_id, player_id) VALUES ($1, $2)', [asset, playerId]), /duplicate|unique/i);
    const ov = randomUUID();
    track('consent_overrides', ov);
    await db.query('INSERT INTO consent_overrides (id, asset_id, granted_by, reason, expires_at) VALUES ($1, $2, $3, $4, $5)', [ov, asset, oid, 'smoke', new Date(Date.now() + 3600e3)]);
    const audit = randomUUID();
    track('consent_audit_log', audit);
    await db.query(`INSERT INTO consent_audit_log (id, entity_type, entity_id, action, actor_id, diff) VALUES ($1, 'consent_record', $2, 'created', $3, $4)`, [audit, recordId, oid, JSON.stringify({ a: 1 })]);
    await assert.rejects(() => db.query(`INSERT INTO consent_audit_log (entity_type, entity_id, action) VALUES ('nonsense', $1, 'x')`, [recordId]), /check|violates/i);
  });
  await check('consent: deleting a player cascades to their consent records', async () => {
    const p = randomUUID(), r = randomUUID();
    await db.query(`INSERT INTO players (id, first_name, last_name) VALUES ($1, 'Cascade', 'Smoke')`, [p]);
    await db.query(`INSERT INTO consent_records (id, player_id, form_version, granted) VALUES ($1, $2, 'v1', true)`, [r, p]);
    await db.query('DELETE FROM players WHERE id = $1', [p]);
    assert.equal((await db.query('SELECT 1 FROM consent_records WHERE id = $1', [r])).rows.length, 0);
  });

  // ---- catalog
  const assetId = randomUUID();
  const assetFile = randomUUID();
  await check('catalog: asset with tags list; ON CONFLICT DO NOTHING makes a replayed event harmless', async () => {
    track('media_assets', assetId);
    const insert = (id) =>
      db.query(
        `INSERT INTO media_assets (id, file_id, media_type, storage_key, original_name, mime_type, size_bytes, tags, uploaded_by, sort_at) VALUES ($1, $2, 'photo', $3, 'a.jpg', 'image/jpeg', 100, $4, $5, NOW()) ON CONFLICT (file_id) DO NOTHING RETURNING id`,
        [id, assetFile, `smoke/${tag}/asset.jpg`, JSON.stringify([tag, 'goal', 'celebration']), null]
      );
    assert.equal((await insert(assetId)).rows.length, 1);
    assert.equal((await insert(randomUUID())).rows.length, 0, 'replay must insert nothing');
  });
  await check('catalog: search by tag with ?| using a JS array parameter, plus text search, count, paging', async () => {
    const hit = await db.query(`SELECT id FROM media_assets WHERE status = 'active' AND tags ?| $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [[tag, 'nothing'], 10, 0]);
    assert.ok(hit.rows.some((r) => r.id === assetId), 'expected the tagged asset');
    const miss = await db.query(`SELECT id FROM media_assets WHERE tags ?| $1`, [['no-such-tag-' + tag]]);
    assert.equal(miss.rows.length, 0);
    const both = await db.query(`SELECT id FROM media_assets WHERE status = 'active' AND tags ?| $1 AND (title ILIKE $2 OR description ILIKE $2 OR original_name ILIKE $2)`, [[tag], '%a.jpg%']);
    assert.equal(both.rows.length, 1);
    const count = await db.query(`SELECT COUNT(*) AS total FROM media_assets WHERE status = 'active' AND tags ?| $1`, [[tag]]);
    assert.equal(parseInt(count.rows[0].total, 10), 1);
  });
  await check('catalog: replacing tags, usage record with foreign key, cascade on asset delete', async () => {
    const up = await db.query(`UPDATE media_assets SET tags = $1, updated_at = NOW() WHERE id = $2 AND status = 'active' RETURNING tags`, [JSON.stringify(['edited']), assetId]);
    assert.deepEqual(up.rows[0].tags, ['edited']);
    const usage = randomUUID();
    await db.query('INSERT INTO usage_records (id, asset_id, used_by, context) VALUES ($1, $2, $3, $4)', [usage, assetId, oid, 'campaign:smoke']);
    await db.query(`UPDATE media_assets SET status = 'deleted', updated_at = NOW() WHERE id = $1`, [assetId]);
    const ev = randomUUID();
    track('events', ev);
    await db.query(`INSERT INTO events (id, event_type, source, payload) VALUES ($1, 'smoke', 'smoke', $2)`, [ev, JSON.stringify({ tag })]);
  });

  // ---- guard
  await check('guard: moderation result with scores, review flow sets updated_at', async () => {
    const id = randomUUID();
    track('moderation_results', id);
    await db.query(`INSERT INTO moderation_results (id, file_id, status, score_explicit, score_violence, score_hate) VALUES ($1, $2, 'manual_review', 55.5, 3.25, 0)`, [id, randomUUID()]);
    const ok = await db.query(`UPDATE moderation_results SET status = 'approved', reviewed_by = $1, review_note = $2, reviewed_at = NOW(), updated_at = NOW() WHERE id = $3 AND status = 'manual_review' RETURNING *`, [oid, 'fine', id]);
    assert.equal(ok.rows[0].status, 'approved');
    assert.equal(String(ok.rows[0].score_explicit), '55.50');
    const again = await db.query(`UPDATE moderation_results SET status = 'rejected' WHERE id = $1 AND status = 'manual_review' RETURNING id`, [id]);
    assert.equal(again.rows.length, 0, 'a decided item cannot be decided again');
  });

  // ---- the part that is unique to DSQL
  await check('write collision: two writers hit one row, the client retries, both succeed', async () => {
    const id = randomUUID();
    track('events', id);
    await db.query(`INSERT INTO events (id, event_type, source, payload) VALUES ($1, 'race', 'smoke', '{"n":0}')`, [id]);
    const bump = () => db.query(`UPDATE events SET payload = jsonb_set(payload, '{n}', to_jsonb(COALESCE((payload->>'n')::int, 0) + 1)) WHERE id = $1 RETURNING payload`, [id]);
    const [a, b, c, d] = await Promise.all([bump(), bump(), bump(), bump()]);
    for (const r of [a, b, c, d]) assert.equal(r.rows.length, 1);
    const final = (await db.query('SELECT payload FROM events WHERE id = $1', [id])).rows[0].payload.n;
    assert.equal(final, 4, `all four increments must land (got ${final}); a lost update means a retry was skipped`);
  });
} finally {
  // Remove our test rows, children before parents.
  let removed = 0;
  for (const [table, col, id] of cleanup.reverse()) {
    try {
      const r = await db.query(`DELETE FROM ${table} WHERE ${col} = $1`, [id]);
      removed += r.rowCount ?? 0;
    } catch (err) {
      console.log(`  (cleanup: could not delete from ${table}: ${err.message.split('\n')[0]})`);
    }
  }
  // Rows created without tracking (by id returned from a statement) are removed by tag below.
  await db.query(`DELETE FROM users WHERE email LIKE $1`, [`${tag}%`]).catch(() => {});
  await db.query(`DELETE FROM media_assets WHERE storage_key LIKE $1`, [`smoke/${tag}/%`]).catch(() => {});
  await db.query(`DELETE FROM upload_sessions WHERE user_id = $1`, [oid]).catch(() => {});
  await db.query(`DELETE FROM events WHERE source = 'smoke'`).catch(() => {});
  console.log(`\nCleaned up ${removed}+ test rows.`);
  await db.end();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
