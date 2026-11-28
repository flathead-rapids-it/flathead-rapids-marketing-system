// Runs the real migrations against an in-memory Postgres (PGlite). No server, no network.
//   node --test "scripts/test/*.test.mjs"

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { appliedMigrations, applyMigrations, findMigrations, lintForDsql, splitStatements, toPostgres } from '../lib/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const noSleep = () => Promise.resolve();

const plain = (pg) => ({ run: (sql) => pg.exec(sql), query: (sql, params) => pg.query(sql, params) });

/**
 * Behaves like Aurora DSQL where it matters for the runner:
 *  - one statement per call, no BEGIN/COMMIT around schema changes
 *  - CREATE INDEX ASYNC accepted (PGlite is given the plain form)
 *  - can be told to fail a statement with a write conflict (SQLSTATE 40001)
 */
function dsqlLike(pg) {
  const calls = [];
  const state = { conflictsToThrow: 0, failOn: null };
  return {
    calls,
    state,
    run: async (sql) => {
      calls.push(sql);
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) throw new Error('DSQL: transaction control not used in migrations');
      if (splitStatements(sql).length > 1) throw new Error('DSQL: more than one statement in one call');
      if (state.failOn && sql.includes(state.failOn)) throw new Error('boom');
      if (state.conflictsToThrow > 0) {
        state.conflictsToThrow--;
        throw Object.assign(new Error('change conflicts with another transaction (OC000)'), { code: '40001' });
      }
      return pg.exec(toPostgres(sql));
    },
    query: (sql, params) => pg.query(sql, params),
  };
}

let pg;
beforeEach(() => {
  pg = new PGlite();
});

const tableNames = async () => (await pg.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename);

function tempMigrations(files) {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  const mdir = join(dir, 'services', '01-x', 'src', 'db', 'migrations');
  mkdirSync(mdir, { recursive: true });
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(mdir, name), sql);
  return dir;
}

describe('splitStatements', () => {
  test('splits on semicolons and trims', () => {
    assert.deepEqual(splitStatements('CREATE TABLE a (x INT);\n\nCREATE TABLE b (y INT);'), ['CREATE TABLE a (x INT)', 'CREATE TABLE b (y INT)']);
  });

  test('keeps the last statement when there is no final semicolon', () => {
    assert.deepEqual(splitStatements('SELECT 1; SELECT 2'), ['SELECT 1', 'SELECT 2']);
  });

  test('does not split on a semicolon inside a string', () => {
    assert.deepEqual(splitStatements("INSERT INTO t VALUES ('a;b'); SELECT 1;"), ["INSERT INTO t VALUES ('a;b')", 'SELECT 1']);
  });

  test("understands '' inside a string", () => {
    assert.deepEqual(splitStatements("INSERT INTO t VALUES ('it''s; ok'); SELECT 1;"), ["INSERT INTO t VALUES ('it''s; ok')", 'SELECT 1']);
  });

  test('drops line and block comments, even with semicolons in them', () => {
    const sql = '-- a; b\nCREATE TABLE a (x INT); /* c; d */ CREATE TABLE b (y INT); -- end;';
    assert.deepEqual(splitStatements(sql), ['CREATE TABLE a (x INT)', 'CREATE TABLE b (y INT)']);
  });

  test('keeps a quoted name intact', () => {
    assert.deepEqual(splitStatements('CREATE TABLE "a;b" (x INT);'), ['CREATE TABLE "a;b" (x INT)']);
  });

  test('keeps a $$ body in one piece', () => {
    const body = 'CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql';
    assert.deepEqual(splitStatements(body + '; SELECT 1;'), [body, 'SELECT 1']);
  });

  test('returns nothing for empty or comment-only input', () => {
    assert.deepEqual(splitStatements(''), []);
    assert.deepEqual(splitStatements('  \n'), []);
    assert.deepEqual(splitStatements('-- only a comment\n/* and another */'), []);
    assert.deepEqual(splitStatements(';;;'), []);
  });
});

describe('toPostgres', () => {
  test('turns CREATE INDEX ASYNC into CREATE INDEX', () => {
    assert.equal(toPostgres('CREATE INDEX ASYNC IF NOT EXISTS i ON t(a)'), 'CREATE INDEX IF NOT EXISTS i ON t(a)');
  });
  test('keeps UNIQUE', () => {
    assert.equal(toPostgres('create unique index async i on t(a)'), 'create unique index i on t(a)');
  });
  test('leaves everything else alone', () => {
    const sql = 'CREATE TABLE t (a INT); SELECT * FROM async_jobs;';
    assert.equal(toPostgres(sql), sql);
  });
});

describe('lintForDsql: what Aurora DSQL cannot run', () => {
  const bad = [
    ['an array column', 'CREATE TABLE t (tags TEXT[] NOT NULL DEFAULT \'{}\');', /array/i],
    ['a function', 'CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;', /functions, triggers/i],
    ['a trigger', 'CREATE TRIGGER x BEFORE UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f();', /triggers/i],
    ['an extension', 'CREATE EXTENSION IF NOT EXISTS pgcrypto;', /extensions/i],
    ['a custom type', "CREATE TYPE mood AS ENUM ('a');", /types/i],
    ['a sequence', 'CREATE SEQUENCE s;', /sequences/i],
    ['a policy', 'CREATE POLICY p ON t USING (true);', /policies/i],
    ['PL/pgSQL', 'DO $$ BEGIN END $$ LANGUAGE plpgsql;', /PL\/pgSQL/],
    ['a GIN index', 'CREATE INDEX ASYNC i ON t USING GIN (tags);', /GIN/],
    ['a plain CREATE INDEX', 'CREATE INDEX i ON t (a);', /ASYNC/],
    ['a plain unique index', 'CREATE UNIQUE INDEX i ON t (a);', /ASYNC/],
    ['a partial index', 'CREATE INDEX ASYNC i ON t (a) WHERE a IS NOT NULL;', /partial/],
    ['TRUNCATE', 'TRUNCATE t;', /TRUNCATE/],
    ['a serial column', 'CREATE TABLE t (id SERIAL PRIMARY KEY);', /UUID/],
    ['a temp table', 'CREATE TEMP TABLE t (a INT);', /temporary/],
  ];
  for (const [name, sql, expected] of bad) {
    test(`flags ${name}`, () => {
      const problems = lintForDsql(sql);
      assert.ok(problems.length > 0, `expected a problem for: ${sql}`);
      assert.match(problems.map((p) => p.message).join(' | '), expected);
    });
  }

  test('passes SQL that DSQL accepts', () => {
    const ok = `CREATE TABLE IF NOT EXISTS t (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tags JSONB NOT NULL DEFAULT '[]');
                CREATE INDEX ASYNC IF NOT EXISTS i ON t(id);
                CREATE UNIQUE INDEX ASYNC IF NOT EXISTS u ON t(id);`;
    assert.deepEqual(lintForDsql(ok), []);
  });

  test("does not mistake the text '[]' in a default for an array type", () => {
    assert.deepEqual(lintForDsql("CREATE TABLE t (tags JSONB NOT NULL DEFAULT '[]');"), []);
  });

  test('ignores comments that mention forbidden things', () => {
    assert.deepEqual(lintForDsql('-- no triggers or TEXT[] here\n/* CREATE TRIGGER x */ CREATE TABLE t (a INT);'), []);
  });

  test('reports the line number', () => {
    const [p] = lintForDsql('CREATE TABLE a (x INT);\n\nTRUNCATE a;');
    assert.equal(p.line, 3);
  });

  test('EVERY migration in this repo is DSQL-clean (guard against regressions)', () => {
    const offenders = [];
    for (const m of findMigrations(root)) {
      const sql = readFileSync(m.path, 'utf8');
      for (const p of lintForDsql(sql)) offenders.push(`${m.service}/${m.file} line ${p.line}: ${p.message}`);
    }
    assert.deepEqual(offenders, []);
  });
});

describe('finding migrations', () => {
  test('finds every service migration, in service order', () => {
    const found = findMigrations(root);
    assert.ok(found.length >= 5);
    assert.deepEqual(found.map((m) => m.service), [...found.map((m) => m.service)].sort());
    assert.equal(found[0].service, '01-identity');
  });
});

describe('postgres dialect (one transaction per file)', () => {
  test('all real migrations run cleanly on an empty database', async () => {
    const ran = await applyMigrations(plain(pg), findMigrations(root));
    assert.equal(ran.length, findMigrations(root).length);
    const tables = await tableNames();
    for (const t of ['users', 'upload_sessions', 'uploaded_files', 'moderation_results', 'players', 'consent_records', 'media_assets', 'usage_records', 'schema_migrations']) {
      assert.ok(tables.includes(t), `missing table ${t}`);
    }
  });

  test('running them again applies nothing', async () => {
    await applyMigrations(plain(pg), findMigrations(root));
    assert.deepEqual(await applyMigrations(plain(pg), findMigrations(root)), []);
  });

  test('a failing file rolls back completely and is not recorded', async () => {
    const dir = tempMigrations({ '001_bad.sql': 'CREATE TABLE half_done (id INT); SELECT * FROM table_that_does_not_exist;' });
    await assert.rejects(() => applyMigrations(plain(pg), findMigrations(dir)), /001_bad\.sql failed/);
    assert.ok(!(await tableNames()).includes('half_done'));
    assert.equal((await appliedMigrations(plain(pg))).size, 0);
  });

  test('a later file still runs after an earlier one was applied', async () => {
    const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE a (id INT);' });
    await applyMigrations(plain(pg), findMigrations(dir));
    writeFileSync(join(dir, 'services', '01-x', 'src', 'db', 'migrations', '002_b.sql'), 'CREATE TABLE b (id INT);');
    assert.deepEqual(await applyMigrations(plain(pg), findMigrations(dir)), ['01-x/002_b.sql']);
  });
});

describe('dsql dialect (one statement at a time)', () => {
  test('all real migrations run, using only single statements and no BEGIN/COMMIT', async () => {
    const db = dsqlLike(pg);
    const ran = await applyMigrations(db, findMigrations(root), { dialect: 'dsql', sleep: noSleep });
    assert.equal(ran.length, findMigrations(root).length);
    assert.ok(db.calls.length > 20, 'expected many separate statements');
    assert.ok((await tableNames()).includes('media_assets'));
  });

  test('records a file only after every statement in it has run', async () => {
    const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE a (id INT); CREATE TABLE b (id INT); CREATE TABLE c (id INT);' });
    const db = dsqlLike(pg);
    db.state.failOn = 'TABLE c';
    await assert.rejects(() => applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }), /001_a\.sql failed: boom/);
    assert.equal((await appliedMigrations(plain(pg))).size, 0, 'a half-run file must not be recorded');
    assert.ok((await tableNames()).includes('a'), 'statements before the failure did run');
  });

  test('after a half-run file, running again finishes it (statements are safe to repeat)', async () => {
    const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE IF NOT EXISTS a (id INT); CREATE TABLE IF NOT EXISTS c (id INT);' });
    const db = dsqlLike(pg);
    db.state.failOn = 'TABLE IF NOT EXISTS c';
    await assert.rejects(() => applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }));
    db.state.failOn = null;
    assert.deepEqual(await applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }), ['01-x/001_a.sql']);
    assert.deepEqual((await tableNames()).filter((t) => ['a', 'c'].includes(t)), ['a', 'c']);
  });

  test('retries a statement that hits a write conflict (40001), then succeeds', async () => {
    const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE IF NOT EXISTS a (id INT);' });
    const db = dsqlLike(pg);
    db.state.conflictsToThrow = 2;
    assert.deepEqual(await applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }), ['01-x/001_a.sql']);
  });

  test('gives up if the conflict never clears', async () => {
    const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE IF NOT EXISTS a (id INT);' });
    const db = dsqlLike(pg);
    db.state.conflictsToThrow = 1000;
    await assert.rejects(() => applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }), /OC000/);
  });

  test('refuses a file DSQL cannot run, before sending anything', async () => {
    const dir = tempMigrations({ '001_bad.sql': 'CREATE TABLE t (tags TEXT[]);' });
    const db = dsqlLike(pg);
    await assert.rejects(() => applyMigrations(db, findMigrations(dir), { dialect: 'dsql', sleep: noSleep }), /will not run on Aurora DSQL[\s\S]*array/i);
    assert.ok(!db.calls.some((c) => c.includes('TEXT[]')), 'the bad statement must not be sent');
  });

  test('running again applies nothing', async () => {
    const db = dsqlLike(pg);
    await applyMigrations(db, findMigrations(root), { dialect: 'dsql', sleep: noSleep });
    assert.deepEqual(await applyMigrations(db, findMigrations(root), { dialect: 'dsql', sleep: noSleep }), []);
  });
});

describe('the schema itself', () => {
  beforeEach(async () => {
    await applyMigrations(plain(pg), findMigrations(root));
  });

  test('user ids are Entra object IDs (GUIDs): an upload session rejects anything else', async () => {
    await pg.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web')`, [GUID]);
    await assert.rejects(() => pg.query(`INSERT INTO upload_sessions (user_id, source) VALUES ($1, 'web')`, ['user-abc']), /uuid/i);
  });

  test('an anonymous upload session has no owner', async () => {
    const { rows } = await pg.query(`INSERT INTO upload_sessions (source) VALUES ('web') RETURNING user_id`);
    assert.equal(rows[0].user_id, null);
  });

  test('the users table is keyed by the oid itself, and email is unique', async () => {
    await pg.query(`INSERT INTO users (id, email, display_name, roles) VALUES ($1, 'a@b.org', 'A', $2)`, [GUID, JSON.stringify(['admin'])]);
    await assert.rejects(() => pg.query(`INSERT INTO users (id, email, display_name) VALUES ($1, 'c@d.org', 'C')`, [GUID]), /duplicate|unique/i);
    await assert.rejects(() => pg.query(`INSERT INTO users (id, email, display_name) VALUES (gen_random_uuid(), 'a@b.org', 'C')`), /duplicate|unique/i);
  });

  test('roles come back as a real list, ready for the API', async () => {
    await pg.query(`INSERT INTO users (id, email, display_name, roles) VALUES ($1, 'a@b.org', 'A', $2)`, [GUID, JSON.stringify(['admin', 'volunteer'])]);
    const { rows } = await pg.query('SELECT roles FROM users');
    assert.deepEqual(rows[0].roles, ['admin', 'volunteer']);
  });

  test('a user with no roles defaults to an empty list', async () => {
    await pg.query(`INSERT INTO users (id, email, display_name) VALUES ($1, 'a@b.org', 'A')`, [GUID]);
    assert.deepEqual((await pg.query('SELECT roles FROM users')).rows[0].roles, []);
  });

  test('asset tags can be searched with the same operator the service uses (?|)', async () => {
    const insert = (file, tags) =>
      pg.query(`INSERT INTO media_assets (file_id, media_type, storage_key, original_name, mime_type, size_bytes, tags) VALUES ($1, 'photo', 'k', 'n', 'image/jpeg', 1, $2)`, [file, JSON.stringify(tags)]);
    await insert('11111111-1111-4111-8111-111111111111', ['goal', 'celebration']);
    await insert('22222222-2222-4222-8222-222222222222', ['practice']);
    await insert('33333333-3333-4333-8333-333333333333', []);

    const match = async (wanted) => (await pg.query('SELECT file_id FROM media_assets WHERE tags ?| $1 ORDER BY file_id', [wanted])).rows.length;
    assert.equal(await match(['goal']), 1);
    assert.equal(await match(['goal', 'practice']), 2);
    assert.equal(await match(['nothing']), 0);
  });

  test('consent allowed_uses is a list and reads back as one', async () => {
    const { rows: p } = await pg.query(`INSERT INTO players (first_name, last_name) VALUES ('A', 'B') RETURNING id`);
    await pg.query(`INSERT INTO consent_records (player_id, form_version, granted, allowed_uses) VALUES ($1, 'v1', true, $2)`, [p[0].id, JSON.stringify(['website', 'print'])]);
    assert.deepEqual((await pg.query('SELECT allowed_uses FROM consent_records')).rows[0].allowed_uses, ['website', 'print']);
  });

  test('deleting a player removes their consent records (cascade still works)', async () => {
    const { rows: p } = await pg.query(`INSERT INTO players (first_name, last_name) VALUES ('A', 'B') RETURNING id`);
    await pg.query(`INSERT INTO consent_records (player_id, form_version, granted) VALUES ($1, 'v1', true)`, [p[0].id]);
    await pg.query('DELETE FROM players WHERE id = $1', [p[0].id]);
    assert.equal((await pg.query('SELECT * FROM consent_records')).rows.length, 0);
  });

  test('updated_at is no longer set by the database: the service must set it', async () => {
    const { rows } = await pg.query(`INSERT INTO players (first_name, last_name) VALUES ('A', 'B') RETURNING id, updated_at`);
    await new Promise((r) => setTimeout(r, 15));
    await pg.query(`UPDATE players SET first_name = 'Z' WHERE id = $1`, [rows[0].id]);
    const after = (await pg.query('SELECT updated_at FROM players WHERE id = $1', [rows[0].id])).rows[0].updated_at;
    assert.equal(+after, +rows[0].updated_at, 'no trigger should have moved updated_at');
  });
});
