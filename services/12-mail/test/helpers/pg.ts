// An in-memory Postgres (PGlite) with the service's REAL migrations applied, behind the same Store the service uses.
// Same engine as the repo's migration test. It is not DSQL: it does not raise 40001 and has no 3,000-row limit.
// The retry helper is tested with a fake store (unit/tx.test.ts), and the SQL runs on real DSQL with `npm run db:smoke`.
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { setStore, type Conn, type Store } from '../../src/lib/db';

const MIGRATIONS = path.join(__dirname, '../../src/db/migrations');

export interface TestStore extends Store {
  pg: PGlite;
}

export async function newTestStore(): Promise<TestStore> {
  const pg = new PGlite();
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX');
    await pg.exec(sql);
    await pg.exec(sql); // every statement must be safe to run twice
  }
  // PGlite is one session, so a transaction holds a lock until it ends.
  let tail: Promise<void> = Promise.resolve();
  const run = (sql: string, params?: unknown[]) => pg.query(sql, params as any[]).then((r) => ({ rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }));
  const store: TestStore = {
    pg,
    query: (sql, params) => tail.then(() => run(sql, params)),
    connect: async () => {
      let release!: () => void;
      const mine = new Promise<void>((r) => (release = r));
      const wait = tail;
      tail = tail.then(() => mine);
      await wait;
      const conn: Conn = { query: (sql, params) => run(sql, params), release };
      return conn;
    },
    end: () => pg.close(),
  };
  return store;
}

/** For a test file: one database per file (migrations run once), emptied before every test, wired into the service. */
export function useTestDb(): { store: () => TestStore } {
  let current: TestStore;
  beforeAll(async () => {
    current = await newTestStore();
    setStore(current);
  });
  beforeEach(async () => {
    const { rows } = await current.pg.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
    for (const t of rows) await current.pg.exec(`DELETE FROM "${t.tablename}"`);
  });
  afterAll(async () => {
    setStore(null);
    await current.end();
  });
  return { store: () => current };
}
