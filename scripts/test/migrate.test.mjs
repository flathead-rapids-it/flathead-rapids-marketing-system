// Runs the real migrations against an in-memory Postgres (PGlite). No server, no network.
//   node --test scripts/test/

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, appliedMigrations, findMigrations, hardenSchema, tablesWithoutRls } from '../lib/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

function adapter(pg) {
  return { run: (sql) => pg.exec(sql), query: (sql, params) => pg.query(sql, params) };
}

let pg;
let db;
beforeEach(async () => {
  pg = new PGlite();
  db = adapter(pg);
});

const tableNames = async () =>
  (await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename);

describe('findMigrations', () => {
  test('finds every service migration, in service order', () => {
    const found = findMigrations(root);
    assert.deepEqual(found.map((m) => m.service), [...found.map((m) => m.service)].sort());
    assert.ok(found.length >= 5);
    assert.equal(found[0].service, '01-identity');
  });
});

describe('applying the real migrations', () => {
  test('all of them run cleanly on an empty database', async () => {
    const ran = await applyMigrations(db, findMigrations(root));
    assert.equal(ran.length, findMigrations(root).length);

    const tables = await tableNames();
    for (const expected of ['users', 'upload_sessions', 'uploaded_files', 'moderation_results', 'media_assets', 'usage_records', 'schema_migrations']) {
      assert.ok(tables.includes(expected), `missing table ${expected}`);
    }
  });

  test('running them again applies nothing', async () => {
    await applyMigrations(db, findMigrations(root));
    const again = await applyMigrations(db, findMigrations(root));
    assert.deepEqual(again, []);
  });

  test('applied migrations are remembered', async () => {
    await applyMigrations(db, findMigrations(root));
    const done = await appliedMigrations(db);
    assert.ok(done.has('01-identity/001_create_users.sql'));
  });

  test('a failing migration rolls back completely and is not recorded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    const mdir = join(dir, 'services', '01-x', 'src', 'db', 'migrations');
    mkdirSync(mdir, { recursive: true });
    writeFileSync(join(mdir, '001_bad.sql'), 'CREATE TABLE half_done (id INT); SELECT * FROM table_that_does_not_exist;');

    await assert.rejects(() => applyMigrations(db, findMigrations(dir)), /001_bad\.sql failed/);
    assert.ok(!(await tableNames()).includes('half_done'), 'partial table was left behind');
    assert.equal((await appliedMigrations(db)).size, 0);
  });

  test('later migrations still run after an earlier one was applied', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    const mdir = join(dir, 'services', '01-x', 'src', 'db', 'migrations');
    mkdirSync(mdir, { recursive: true });
    writeFileSync(join(mdir, '001_a.sql'), 'CREATE TABLE a (id INT);');
    await applyMigrations(db, findMigrations(dir));
    writeFileSync(join(mdir, '002_b.sql'), 'CREATE TABLE b (id INT);');
    assert.deepEqual(await applyMigrations(db, findMigrations(dir)), ['01-x/002_b.sql']);
  });
});

describe('lock-down (row-level security)', () => {
  test('before locking down, tables are open', async () => {
    await applyMigrations(db, findMigrations(root));
    assert.ok((await tablesWithoutRls(db)).length > 0);
  });

  test('after locking down, every table has row-level security', async () => {
    await applyMigrations(db, findMigrations(root));
    await hardenSchema(db);
    assert.deepEqual(await tablesWithoutRls(db), []);
  });

  test('can be run twice', async () => {
    await applyMigrations(db, findMigrations(root));
    await hardenSchema(db);
    await hardenSchema(db);
    assert.deepEqual(await tablesWithoutRls(db), []);
  });

  test('the web API roles (anon, authenticated) can read nothing, as on Supabase', async () => {
    await applyMigrations(db, findMigrations(root));
    // Supabase starts with these roles holding rights on public tables.
    await db.run(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon, authenticated;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;`);
    await db.run(`INSERT INTO users (id, email, display_name) VALUES ('${GUID}', 'a@b.org', 'A')`);

    // Before: the public key could read every row.
    await db.run('SET ROLE anon');
    assert.equal((await db.query('SELECT * FROM users')).rows.length, 1);
    await db.run('RESET ROLE');

    await hardenSchema(db);

    for (const role of ['anon', 'authenticated']) {
      await db.run(`SET ROLE ${role}`);
      await assert.rejects(() => db.query('SELECT * FROM users'), /permission denied/, `${role} could still read users`);
      await assert.rejects(() => db.query('SELECT * FROM consent_records'), /permission denied/);
      await db.run('RESET ROLE');
    }
  });

  test('the owner (our services) can still read and write after lock-down', async () => {
    await applyMigrations(db, findMigrations(root));
    await hardenSchema(db);
    await db.run(`INSERT INTO users (id, email, display_name) VALUES ('${GUID}', 'a@b.org', 'A')`);
    assert.equal((await db.query('SELECT * FROM users')).rows.length, 1);
  });
});

describe('user ids are Entra object IDs (GUIDs)', () => {
  beforeEach(async () => {
    await applyMigrations(db, findMigrations(root));
  });

  test('an upload session accepts a GUID owner and rejects a non-GUID', async () => {
    await db.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web')`, [GUID]);
    await assert.rejects(() => db.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web')`, ['user-abc']), /uuid/i);
  });

  test('an anonymous upload session has no owner', async () => {
    const { rows } = await db.query(`INSERT INTO upload_sessions (source) VALUES ('web') RETURNING user_id`);
    assert.equal(rows[0].user_id, null);
  });

  test('the users table is keyed by the oid itself', async () => {
    await db.run(`INSERT INTO users (id, email, display_name, roles) VALUES ('${GUID}', 'a@b.org', 'A', '{admin}')`);
    await assert.rejects(() => db.run(`INSERT INTO users (id, email, display_name) VALUES ('${GUID}', 'c@d.org', 'C')`), /duplicate|unique/i);
  });
});
