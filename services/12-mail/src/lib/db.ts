// The database handle. Production: a pg pool signed in by @frys/db (DSQL on AWS, DATABASE_URL locally).
// Tests: setStore() swaps in an in-memory Postgres (test/helpers/pg.ts).
import { Pool } from 'pg';
import { poolConfig, withRetry } from '@frys/db';

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

/** One connection, held for a transaction. Call release() when done. */
export interface Conn extends Queryable {
  release(): void;
}

export interface Store extends Queryable {
  connect(): Promise<Conn>;
  end(): Promise<void>;
}

export function createPgStore(env: NodeJS.ProcessEnv = process.env): Store {
  // A function handles few requests at once, so a small pool is enough.
  const pool = new Pool({ ...poolConfig({ ...env, DB_POOL_MAX: env.DB_POOL_MAX ?? '4' }) });
  pool.on('error', (err) => console.error('mail database pool error:', err.message));
  return {
    // A single statement is safe to retry on 40001 (a failed commit changes nothing).
    query: (sql, params) => withRetry(() => pool.query(sql, params as any[])),
    connect: async () => {
      const client = await pool.connect();
      return { query: (sql, params) => client.query(sql, params as any[]), release: () => client.release() };
    },
    end: () => pool.end(),
  };
}

let store: Store | null = null;

export function getStore(): Store {
  if (!store) store = createPgStore();
  return store;
}

/** Tests only. */
export function setStore(s: Store | null): void {
  store = s;
}
