// Applies each service's SQL migrations in order and remembers what ran.
//
// Two dialects:
//   "dsql"      Aurora DSQL. One statement per transaction, no mixing schema and data
//               changes, so each statement is sent on its own and retried on conflict.
//               The migration files are written for DSQL (CREATE INDEX ASYNC, no arrays...).
//   "postgres"  Ordinary Postgres (local work, and the in-memory test engine). Each file runs
//               in one transaction, with CREATE INDEX ASYNC turned into CREATE INDEX.
//
// "db" is anything with:
//   run(sql)           run SQL with no parameters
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

/**
 * Splits SQL into single statements and drops comments. Understands '...' strings (with ''),
 * "..." names, -- and block comments, and $tag$...$tag$ bodies, so a ; inside any of those
 * does not split.
 */
export function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  const n = sql.length;

  const flush = () => {
    const stmt = cur.trim();
    if (stmt) out.push(stmt);
    cur = '';
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    if (c === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      cur += ' ';
      continue;
    }
    if (c === "'" || c === '"') {
      const quote = c;
      cur += c;
      i++;
      while (i < n) {
        cur += sql[i];
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            cur += sql[i + 1];
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === '$') {
      const tag = sql.slice(i).match(/^\$[A-Za-z_]*\$/)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        cur += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (c === ';') {
      flush();
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  flush();
  return out;
}

/** CREATE INDEX ASYNC is DSQL-only. Plain Postgres wants CREATE INDEX. */
export function toPostgres(sql) {
  return sql.replace(/(\bCREATE(?:\s+UNIQUE)?\s+INDEX)\s+ASYNC\b/gi, '$1');
}

/** Blank out comments and quoted text, keeping the layout, so rules only see real SQL. */
function stripNoise(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/'(?:[^']|'')*'/g, (m) => "'" + ' '.repeat(Math.max(0, m.length - 2)) + "'");
}

const DSQL_RULES = [
  [/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE|TRIGGER|EXTENSION|TYPE|SEQUENCE|DOMAIN|RULE|POLICY|MATERIALIZED\s+VIEW)\b/i, 'DSQL has no functions, triggers, extensions, types, sequences or policies'],
  [/\bCREATE\s+(?:GLOBAL\s+|LOCAL\s+)?(?:TEMP|TEMPORARY|UNLOGGED)\s+TABLE\b/i, 'DSQL has no temporary or unlogged tables'],
  [/\bLANGUAGE\s+plpgsql\b/i, 'DSQL has no PL/pgSQL'],
  [/\[\s*\]/, 'DSQL cannot store array columns. Use JSONB.'],
  [/\bUSING\s+(?:GIN|GIST|HASH|BRIN|SPGIST)\b/i, 'DSQL indexes are not GIN, GiST, hash or BRIN'],
  [/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?!\s+ASYNC\b)/i, 'DSQL needs CREATE INDEX ASYNC'],
  [/\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+ASYNC\b[^;]*\)\s*WHERE\b/i, 'DSQL indexes cannot be partial (no WHERE)'],
  [/\bTRUNCATE\b/i, 'DSQL has no TRUNCATE. Use DELETE or DROP TABLE.'],
  [/\b(?:BIG|SMALL)?SERIAL\b/i, 'Use UUIDs with gen_random_uuid(). Serial columns need sequences.'],
];

/** Problems that would stop a migration from running on Aurora DSQL. Empty means it looks fine. */
export function lintForDsql(sql) {
  const clean = stripNoise(sql);
  const problems = [];
  for (const [pattern, message] of DSQL_RULES) {
    const m = pattern.exec(clean);
    if (m) {
      const line = clean.slice(0, m.index).split('\n').length;
      problems.push({ line, message, text: m[0].trim() });
    }
  }
  return problems;
}

const BOOKKEEPING = `CREATE TABLE IF NOT EXISTS schema_migrations (
  service    TEXT NOT NULL,
  file       TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (service, file)
)`;

export async function appliedMigrations(db, { sleep } = {}) {
  await retrying(() => db.run(BOOKKEEPING), { sleep });
  const { rows } = await retrying(() => db.query('SELECT service, file FROM schema_migrations'), { sleep });
  return new Set(rows.map((r) => `${r.service}/${r.file}`));
}

const isConflict = (err) => err?.code === '40001';

/** DSQL asks writers (and anyone whose view of the schema is stale) to try again. */
async function retrying(fn, { attempts = 6, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isConflict(err) || attempt >= attempts) throw err;
      await sleep(100 * attempt);
    }
  }
}

/**
 * Runs the migrations not yet applied. Returns what it ran.
 *
 * DSQL cannot make a file atomic, so a file that stops half way is run again from its
 * first statement next time. Every statement is written to be safe to repeat.
 */
export async function applyMigrations(db, migrations, { dialect = 'postgres', log = () => {}, sleep } = {}) {
  const done = await appliedMigrations(db, { sleep });
  const ran = [];

  for (const m of migrations) {
    const id = `${m.service}/${m.file}`;
    if (done.has(id)) {
      log(`skip   ${id}`);
      continue;
    }
    const sql = readFileSync(m.path, 'utf8');

    if (dialect === 'dsql') {
      const problems = lintForDsql(sql);
      if (problems.length) throw new Error(`${id} will not run on Aurora DSQL:\n` + problems.map((p) => `  line ${p.line}: ${p.message} (${p.text})`).join('\n'));

      const statements = splitStatements(sql);
      try {
        for (const [i, statement] of statements.entries()) {
          await retrying(() => db.run(statement), { sleep });
          log(`  ${id} statement ${i + 1}/${statements.length}`);
        }
        await retrying(() => db.query('INSERT INTO schema_migrations (service, file) VALUES ($1, $2)', [m.service, m.file]), { sleep });
      } catch (err) {
        throw new Error(`${id} failed: ${err.message}`);
      }
    } else {
      await db.run('BEGIN');
      try {
        await db.run(toPostgres(sql));
        await db.query('INSERT INTO schema_migrations (service, file) VALUES ($1, $2)', [m.service, m.file]);
        await db.run('COMMIT');
      } catch (err) {
        await db.run('ROLLBACK').catch(() => {});
        throw new Error(`${id} failed: ${err.message}`);
      }
    }

    log(`apply  ${id}`);
    ran.push(id);
  }
  return ran;
}
