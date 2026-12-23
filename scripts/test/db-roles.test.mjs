import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planRoles, applyRoles, iamRolesFor, SERVICE_GRANTS, MEAS_TABLES } from '../lib/db-roles.mjs';

const opts = { accountId: '123456789012', prefix: 'frys-staging' };
const sqls = () => planRoles(opts).map((s) => s.sql);

test('one role per service', () => {
  for (const s of Object.keys(SERVICE_GRANTS)) assert.ok(sqls().includes(`CREATE ROLE frys_${s} WITH LOGIN`));
});

test('event Lambdas share their service role', () => {
  assert.deepEqual(iamRolesFor('guard', opts), [
    'arn:aws:iam::123456789012:role/frys-staging-guard-api',
    'arn:aws:iam::123456789012:role/frys-staging-guard-lambda',
  ]);
  assert.deepEqual(iamRolesFor('ingest', opts), ['arn:aws:iam::123456789012:role/frys-staging-ingest-api']);
});

test('reel Lambdas sign in as their service role; the analyzer has its own narrow role', () => {
  const p = 'arn:aws:iam::123456789012:role/frys-staging-';
  assert.ok(iamRolesFor('studio', opts).includes(`${p}reel-render-lambda`));
  assert.ok(iamRolesFor('publisher', opts).includes(`${p}reel-poller-lambda`));
  assert.ok(iamRolesFor('analytics', opts).includes(`${p}analytics-collector-lambda`));
  assert.deepEqual(iamRolesFor('beat', opts), [`${p}beat-analyze-lambda`]);
  assert.deepEqual(sqls().filter((s) => s.endsWith('TO frys_beat')), ['GRANT SELECT, UPDATE ON audio_beat_grids TO frys_beat']);
});

test('ingest cannot touch consent tables', () => {
  const ingest = sqls().filter((s) => s.endsWith('TO frys_ingest'));
  assert.ok(ingest.every((s) => !/consent|players|users/.test(s)));
});

test('ingest only reads the tables it checks for duplicate photos', () => {
  const ingest = sqls().filter((s) => s.endsWith('TO frys_ingest') && /media_assets|moderation_results|asset_dup_links/.test(s));
  assert.deepEqual(ingest.sort(), [
    'GRANT SELECT ON asset_dup_links TO frys_ingest',
    'GRANT SELECT ON media_assets TO frys_ingest',
    'GRANT SELECT ON moderation_results TO frys_ingest',
  ]);
});

test('nobody may change or delete the consent audit log', () => {
  const audit = sqls().filter((s) => s.includes(' ON consent_audit_log '));
  assert.deepEqual(audit, ['GRANT SELECT, INSERT ON consent_audit_log TO frys_consent']);
});

test('only the publisher role may read the history; studio cannot write media_assets', () => {
  assert.ok(sqls().includes('GRANT SELECT ON media_assets TO frys_studio'));
  assert.ok(sqls().every((s) => !/published_posts|publish_attempts/.test(s) || s.endsWith('TO frys_publisher') || s === 'GRANT SELECT ON published_posts TO frys_studio' || s === 'GRANT SELECT ON published_posts TO frys_analytics' || s === 'GRANT SELECT ON published_posts TO frys_planner'));
  // The Planner reads published_posts (SELECT only) so a deleted live post leaves Today and shows in history.
  assert.ok(sqls().includes('GRANT SELECT ON published_posts TO frys_planner'));
  // The old campaign tables are dropped: no grant may name them any more.
  assert.ok(sqls().every((s) => !/ON campaign/.test(s)));
  // Catalog may only read posts of objectives, to refuse deleting a photo a waiting or approved post uses.
  assert.ok(sqls().includes('GRANT SELECT ON media_items TO frys_catalog'));
  assert.ok(sqls().includes('GRANT SELECT ON media_item_assets TO frys_catalog'));
});

test('no service is granted the migrations bookkeeping table', () => {
  assert.ok(sqls().every((s) => !s.includes('schema_migrations')));
});

test('refuses values that could change the SQL', () => {
  assert.throws(() => planRoles({ ...opts, accountId: "1'; DROP" }), /account/);
  assert.throws(() => planRoles({ ...opts, prefix: 'a b' }), /prefix/);
});

test('apply skips what already exists and stops on a real error', async () => {
  const ran = [];
  const db = {
    query: async (sql) => {
      ran.push(sql);
      if (sql.startsWith('CREATE ROLE')) throw new Error('role "x" already exists');
      if (sql.includes('boom')) throw new Error('permission denied');
    },
  };
  await applyRoles(db, [{ sql: 'CREATE ROLE a WITH LOGIN', okIfExists: true }, { sql: 'GRANT SELECT ON t TO a', okIfExists: false }]);
  assert.equal(ran.length, 2);
  await assert.rejects(applyRoles(db, [{ sql: 'GRANT boom', okIfExists: false }]), /permission denied/);
  await assert.rejects(applyRoles(db, [{ sql: 'CREATE ROLE a WITH LOGIN', okIfExists: false }]), /already exists/);
});

test('studio owns asset_thumbs; catalog may only read it', () => {
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE, DELETE ON asset_thumbs TO frys_studio'));
  assert.ok(sqls().includes('GRANT SELECT ON asset_thumbs TO frys_catalog'));
  assert.ok(sqls().filter((s) => s.includes(' ON asset_thumbs ')).length === 2);
});

test('studio owns asset_playback, its playback Lambda signs in as studio, catalog may only read it', () => {
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE, DELETE ON asset_playback TO frys_studio'));
  assert.ok(sqls().includes('GRANT SELECT ON asset_playback TO frys_catalog'));
  assert.ok(sqls().filter((s) => s.includes(' ON asset_playback ')).length === 2);
  assert.ok(sqls().some((s) => s.startsWith('AWS IAM GRANT frys_studio TO') && s.endsWith('-playback-lambda\'')));
});

test('studio owns reel_renders; analytics and planner may only read it', () => {
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE, DELETE ON reel_renders TO frys_studio'));
  // Planner reads it for a post's Reel state ("permission denied for table reel_renders" otherwise).
  assert.deepEqual(sqls().filter((s) => s.includes(' ON reel_renders ') && !s.endsWith('TO frys_studio')).sort(),
    ['GRANT SELECT ON reel_renders TO frys_analytics', 'GRANT SELECT ON reel_renders TO frys_planner']);
});

test('studio may only read media_item_reels, media_items and objectives (to refuse deleting a Reel in use)', () => {
  assert.ok(sqls().includes('GRANT SELECT ON media_item_reels TO frys_studio'));
  assert.ok(sqls().includes('GRANT SELECT ON media_items TO frys_studio'));
  // published_posts: read-only, for the Reel post summary and usage.
  assert.ok(sqls().includes('GRANT SELECT ON published_posts TO frys_studio'));
});

test('analytics owns the meas_* tables in migration 001 and only reads the tables it measures', () => {
  const sql = readFileSync(new URL('../../services/10-analytics/src/db/migrations/001_create_measurement_tables.sql', import.meta.url), 'utf8');
  const created = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual([...MEAS_TABLES].sort(), created);
  const grants = SERVICE_GRANTS.analytics.tables;
  for (const t of created) assert.ok(grants[t], `no grant for ${t}`);
  for (const [t, p] of Object.entries(grants)) if (!t.startsWith('meas_') && t !== 'signup_events') assert.deepEqual(p, ['SELECT'], t);
  assert.ok(sqls().some((s) => s.startsWith('AWS IAM GRANT frys_analytics TO') && s.endsWith('-analytics-api\'')));
  // No other service touches meas_ tables.
  assert.ok(sqls().every((s) => !/ ON meas_/.test(s) || s.endsWith('TO frys_analytics')));
});

test('catalog owns tags, asset_tags and asset_activity; asset_activity can only grow, only asset_tags can lose rows', () => {
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE ON tags TO frys_catalog'));
  assert.ok(sqls().includes('GRANT SELECT, INSERT, UPDATE, DELETE ON asset_tags TO frys_catalog'));
  assert.ok(sqls().includes('GRANT SELECT, INSERT ON asset_activity TO frys_catalog'));
  for (const t of ['tags', 'asset_tags', 'asset_activity']) assert.equal(sqls().filter((s) => s.includes(` ON ${t} `)).length, 1);
});

test('the objective tables: only the planner writes them; others read; media_item_events only grows', () => {
  const migration = readFileSync(new URL('../../services/07-campaign-planner/src/db/migrations/007_objective_model.sql', import.meta.url), 'utf8');
  const created = [...migration.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  for (const t of created) assert.ok(SERVICE_GRANTS.planner.tables[t], `planner has no grant for ${t}`);
  assert.deepEqual(SERVICE_GRANTS.planner.tables.media_item_events, ['SELECT', 'INSERT']);
  for (const t of created) {
    for (const s of sqls().filter((x) => x.includes(` ON ${t} `) && !x.endsWith('TO frys_planner'))) assert.ok(s.startsWith('GRANT SELECT ON '), s);
  }
  // No grant may be written for signup_events except to analytics.
  assert.ok(sqls().filter((s) => s.includes(' ON signup_events ')).every((s) => s.endsWith('TO frys_analytics')));
});

test('catalog owns collections, collection_assets and saved_views, and may delete from them', () => {
  for (const t of ['collections', 'collection_assets', 'saved_views']) {
    assert.ok(sqls().includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO frys_catalog`), t);
    assert.equal(sqls().filter((s) => s.includes(` ON ${t} `)).length, 1, t);
  }
});

test('the mail API and its three worker Lambdas sign in as frys_mail (names match infra/terraform/mail.tf)', () => {
  const p = 'arn:aws:iam::123456789012:role/frys-staging-';
  assert.deepEqual(iamRolesFor('mail', opts), [`${p}mail-api`, `${p}mail-send-lambda`, `${p}mail-events-lambda`, `${p}mail-sweeper-lambda`]);
});

const FACE_TABLES = ['face_erasures', 'face_group_suggestion', 'face_group_person', 'face_not_same', 'face_ops', 'face_op_groups', 'face_vectors', 'face_spend', 'face_flags'];

test('face tables belong to studio alone; the money ledger and op groups only grow', () => {
  for (const t of FACE_TABLES) {
    const grants = sqls().filter((s) => s.startsWith('GRANT') && new RegExp(` ON ${t} TO `).test(s));
    // The Library filter by person: Catalog may SELECT these two (and nothing else about faces).
    const catalogRead = t === 'face_group_person' ? ['GRANT SELECT ON face_group_person TO frys_catalog'] : [];
    assert.deepEqual(grants.filter((g) => !g.endsWith('TO frys_studio')), catalogRead, t);
    assert.equal(grants.filter((g) => g.endsWith('TO frys_studio')).length, 1, t);
  }
  assert.ok(sqls().includes('GRANT SELECT, INSERT ON face_spend TO frys_studio'));
  assert.ok(sqls().includes('GRANT SELECT, INSERT ON face_op_groups TO frys_studio'));
});

test('every face table in the Studio migrations is granted to studio', () => {
  const dir = new URL('../../services/06-asset-studio/src/db/migrations/', import.meta.url);
  const made = new Set();
  for (const f of ['006_faces.sql', '007_face_merges.sql', '012_face_ops.sql', '013_face_ledgers.sql', '014_face_suggestions.sql', '015_face_erasures.sql']) {
    for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS (face\w*)/g)) made.add(m[1]);
  }
  assert.deepEqual([...made].sort(), Object.keys(SERVICE_GRANTS.studio.tables).filter((t) => t.startsWith('face')).sort());
});

test('the face-scan Lambda signs in as the studio role (infra/terraform/face-scan.tf)', () => {
  assert.ok(iamRolesFor('studio', opts).includes('arn:aws:iam::123456789012:role/frys-staging-face-scan-lambda'));
});

test('catalog can only SELECT face_detections and face_group_person (the Library filter by person)', () => {
  const faceGrants = sqls().filter((s) => s.endsWith('TO frys_catalog') && /face/.test(s)).sort();
  assert.deepEqual(faceGrants, ['GRANT SELECT ON face_detections TO frys_catalog', 'GRANT SELECT ON face_group_person TO frys_catalog']);
});

test('the face-video Lambda signs in as the studio role (infra/terraform/face-video.tf)', () => {
  assert.ok(iamRolesFor('studio', opts).includes('arn:aws:iam::123456789012:role/frys-staging-face-video-lambda'));
});
