#!/usr/bin/env node
// Create or update the database tables for every service.
//
//   npm run db:migrate -- --dsql <cluster-endpoint>    Aurora DSQL (signs in with your AWS session)
//   DATABASE_URL=postgresql://... npm run db:migrate   a local Postgres
//   npm run db:migrate -- --lint                       check the SQL against DSQL's limits. Needs no database.
//   add --status to list what is applied and pending, and change nothing.
//
// For DSQL the endpoint can also come from $DSQL_ENDPOINT. Nothing secret is stored: the
// AWS credentials you are signed in with are used to make a 15-minute sign-in token.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { appliedMigrations, applyMigrations, findMigrations, lintForDsql } from './lib/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const migrations = findMigrations(root);

// ---- --lint: no database needed
if (flag('--lint')) {
  let bad = 0;
  for (const m of migrations) {
    for (const p of lintForDsql(readFileSync(m.path, 'utf8'))) {
      bad++;
      console.error(`${m.service}/${m.file} line ${p.line}: ${p.message}  (${p.text})`);
    }
  }
  console.log(bad ? `\n${bad} problem(s). These would fail on Aurora DSQL.` : `All ${migrations.length} migrations look fine for Aurora DSQL.`);
  process.exit(bad ? 1 : 0);
}

// ---- choose the target
const dsqlEndpoint = value('--dsql') ?? process.env.DSQL_ENDPOINT;
const databaseUrl = process.env.DATABASE_URL;
let client;
let dialect;
let label;

if (dsqlEndpoint) {
  const region = value('--region') ?? process.env.AWS_REGION ?? dsqlEndpoint.match(/\.dsql(?:-[a-z0-9]+)?\.([a-z0-9-]+)\.on\.aws$/)?.[1];
  if (!region) {
    console.error('Cannot tell the AWS region from the endpoint. Pass --region us-west-2.');
    process.exit(2);
  }
  const { DsqlSigner } = await import('@aws-sdk/dsql-signer');
  let password;
  try {
    password = await new DsqlSigner({ hostname: dsqlEndpoint, region }).getDbConnectAdminAuthToken();
  } catch (err) {
    console.error(`Could not make a DSQL sign-in token: ${err.message}\nAre you signed in to AWS? Try: aws login`);
    process.exit(1);
  }
  client = new pg.Client({ host: dsqlEndpoint, port: 5432, database: 'postgres', user: 'admin', password, ssl: { rejectUnauthorized: true } });
  dialect = 'dsql';
  label = `Aurora DSQL ${dsqlEndpoint}`;
} else if (databaseUrl) {
  const host = new URL(databaseUrl).host.replace(/^[^@]*@/, '');
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
  client = new pg.Client({ connectionString: databaseUrl, ssl: local ? false : { rejectUnauthorized: true } });
  dialect = 'postgres';
  label = `Postgres ${host}`;
} else {
  console.error('No database chosen. Use --dsql <endpoint>, or set DATABASE_URL for a local Postgres.');
  process.exit(2);
}

const db = { run: (sql) => client.query(sql), query: (sql, params) => client.query(sql, params) };

try {
  await client.connect();
} catch (err) {
  console.error(`Could not connect to ${label}: ${err.message}`);
  process.exit(1);
}

try {
  console.log(`Connected to ${label}`);

  if (flag('--status')) {
    const done = await appliedMigrations(db);
    for (const m of migrations) console.log(`${done.has(`${m.service}/${m.file}`) ? 'applied' : 'PENDING'}  ${m.service}/${m.file}`);
  } else {
    const ran = await applyMigrations(db, migrations, { dialect, log: (line) => console.log(line) });
    console.log(`\nDone. ${ran.length} migration(s) applied.`);
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
