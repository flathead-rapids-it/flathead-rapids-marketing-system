// Applies each service's SQL migrations in order, remembers what ran, and then
// locks the tables down. Works with any "db" that has:
//   run(sql)           run one or more statements, no parameters
//   query(sql, params) run one parameterised statement, returns { rows }

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Every migration, sorted by service folder, then file name. */
export function findMigrations(repoRoot) {
  const servicesDir = join(repoRoot, 'services');
  const out = [];
  for (const service of readdirSync(servicesDir).sort()) {
    const dir = join(servicesDir, service, 'src', 'db', 'migrations');
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      out.push({ service, file, path: join(dir, file) });
    }
  }
  return out;
}

const BOOKKEEPING = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  service    TEXT NOT NULL,
  file       TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (service, file)
);`;

export async function appliedMigrations(db) {
  await db.run(BOOKKEEPING);
  const { rows } = await db.query('SELECT service, file FROM schema_migrations');
  return new Set(rows.map((r) => `${r.service}/${r.file}`));
}

/** Runs the ones not yet applied. Each file is its own transaction. Returns what it ran. */
export async function applyMigrations(db, migrations, log = () => {}) {
  const done = await appliedMigrations(db);
  const ran = [];
  for (const m of migrations) {
    const id = `${m.service}/${m.file}`;
    if (done.has(id)) {
      log(`skip   ${id}`);
      continue;
    }
    const sql = readFileSync(m.path, 'utf8');
    await db.run('BEGIN');
    try {
      await db.run(sql);
      await db.query('INSERT INTO schema_migrations (service, file) VALUES ($1, $2)', [m.service, m.file]);
      await db.run('COMMIT');
    } catch (err) {
      await db.run('ROLLBACK').catch(() => {});
      throw new Error(`${id} failed: ${err.message}`);
    }
    log(`apply  ${id}`);
    ran.push(id);
  }
  return ran;
}

/**
 * Supabase serves every table in "public" through a public web API unless
 * row-level security is on. Turn it on for all of them with no policies, which
 * means "nobody except the owner". Our services connect as the owner, so they
 * are unaffected. Also remove the web API roles' table rights.
 * Safe to run again.
 */
export const HARDEN_SQL = `
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated';
  END IF;
END $$;`;

export async function hardenSchema(db) {
  await db.run(HARDEN_SQL);
}

/** Tables in "public" that do NOT have row-level security on. Should be empty. */
export async function tablesWithoutRls(db) {
  const { rows } = await db.query(
    `SELECT c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
      ORDER BY 1`
  );
  return rows.map((r) => r.name);
}
