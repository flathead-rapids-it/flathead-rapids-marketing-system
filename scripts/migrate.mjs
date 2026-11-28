#!/usr/bin/env node
// Create or update the database tables for every service, then lock them down.
//
//   npm run db:migrate            apply pending migrations, then lock tables down
//   npm run db:migrate -- --status   list what is applied and what is pending (changes nothing)
//   npm run db:migrate -- --check    exit 1 if any table lacks row-level security (changes nothing)
//
// The connection string comes from $DATABASE_URL, or else from the file
// .secrets/database_url (git-ignored). It is never printed.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { applyMigrations, appliedMigrations, findMigrations, hardenSchema, tablesWithoutRls } from './lib/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const flags = new Set(process.argv.slice(2));

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL.trim();
  const file = join(root, '.secrets', 'database_url');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  console.error('No database URL. Set DATABASE_URL, or put it in .secrets/database_url (see docs/database.md).');
  process.exit(2);
}

const url = connectionString();
let host;
try {
  host = new URL(url).host.replace(/^[^@]*@/, '');
} catch {
  console.error('The database URL is not a valid URL.');
  process.exit(2);
}
const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);

const client = new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: true } });
const db = {
  run: (sql) => client.query(sql),
  query: (sql, params) => client.query(sql, params),
};

try {
  await client.connect();
} catch (err) {
  console.error(`Could not connect to ${host}: ${err.message}`);
  if (/self.signed|unable to verify|certificate/i.test(err.message)) {
    console.error('The database certificate is not trusted. Download the Supabase CA certificate and run with NODE_EXTRA_CA_CERTS=/path/to/cert.crt');
  }
  process.exit(1);
}

try {
  console.log(`Connected to ${host}`);
  const migrations = findMigrations(root);

  if (flags.has('--status')) {
    const done = await appliedMigrations(db);
    for (const m of migrations) console.log(`${done.has(`${m.service}/${m.file}`) ? 'applied' : 'PENDING'}  ${m.service}/${m.file}`);
    process.exit(0);
  }

  if (flags.has('--check')) {
    const open = await tablesWithoutRls(db);
    if (open.length) {
      console.error(`Row-level security is OFF on: ${open.join(', ')}`);
      process.exit(1);
    }
    console.log('Row-level security is on for every table.');
    process.exit(0);
  }

  const ran = await applyMigrations(db, migrations, (line) => console.log(line));
  await hardenSchema(db);
  const open = await tablesWithoutRls(db);
  if (open.length) throw new Error(`Row-level security is still off on: ${open.join(', ')}`);
  console.log(`\nDone. ${ran.length} applied, row-level security on for every table.`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
