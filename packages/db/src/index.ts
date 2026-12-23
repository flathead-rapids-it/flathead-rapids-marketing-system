import { Pool, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { DsqlSigner } from '@aws-sdk/dsql-signer';

/**
 * One database client for every service.
 *
 *  - On AWS, set DSQL_ENDPOINT (an Aurora DSQL cluster address). Sign-in uses the
 *    task or function's IAM role: there is no password to store or leak.
 *  - For local work, set DATABASE_URL (a normal Postgres URL).
 */

export { jsonList, InvalidListError, type ListRules } from './json.js';

export type Env = Record<string, string | undefined>;

/** What a transaction body runs its statements on: one connection, held until COMMIT or ROLLBACK. */
export interface TxQuery {
  query<R extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export interface Db {
  query<R extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
  /**
   * Runs `fn` in one transaction (BEGIN ... COMMIT). On a 40001 conflict the WHOLE function runs again, so it may
   * run more than once: keep side effects outside the database out of it. Keep it under 3,000 row writes (DSQL limit).
   * Optional so small test fakes need not have it; use runInTransaction() to call it.
   */
  transaction?<T>(fn: (tx: TxQuery) => Promise<T>, opts?: RetryOptions): Promise<T>;
  end(): Promise<void>;
}

/** Calls db.transaction, or says plainly that this Db cannot. */
export function runInTransaction<T>(db: Db, fn: (tx: TxQuery) => Promise<T>, opts?: RetryOptions): Promise<T> {
  if (!db.transaction) throw new Error('This database handle has no transaction support');
  return db.transaction(fn, opts);
}

/** Makes the IAM sign-in token source. Replaceable so tests need no AWS. */
export type SignerFactory = (hostname: string, region: string) => {
  getDbConnectAdminAuthToken(): Promise<string>;
  getDbConnectAuthToken(): Promise<string>;
};

const defaultSigner: SignerFactory = (hostname, region) => new DsqlSigner({ hostname, region });

/** "abc123.dsql.us-west-2.on.aws" -> "us-west-2" */
export function regionFromEndpoint(endpoint: string): string | undefined {
  return endpoint.match(/\.dsql(?:-[a-z0-9]+)?\.([a-z0-9-]+)\.on\.aws$/)?.[1];
}

export function poolConfig(env: Env, makeSigner: SignerFactory = defaultSigner): PoolConfig {
  const endpoint = env.DSQL_ENDPOINT?.trim();

  if (endpoint) {
    const region = env.AWS_REGION?.trim() || regionFromEndpoint(endpoint);
    if (!region) throw new Error(`Cannot tell the AWS region for DSQL_ENDPOINT "${endpoint}". Set AWS_REGION.`);
    const user = env.DSQL_USER?.trim() || 'admin';
    const signer = makeSigner(endpoint, region);

    return {
      host: endpoint,
      port: 5432,
      database: 'postgres',
      user,
      // Called for every new connection, so a token never outlives its 15 minutes.
      password: () => (user === 'admin' ? signer.getDbConnectAdminAuthToken() : signer.getDbConnectAuthToken()),
      ssl: { rejectUnauthorized: true },
      max: Number(env.DB_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // DSQL ends connections after 60 minutes. Recycle ours first.
      maxLifetimeSeconds: 3000,
    };
  }

  const url = env.DATABASE_URL?.trim();
  if (url) {
    return {
      connectionString: url,
      ssl: env.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : false,
      max: Number(env.DB_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
    };
  }

  throw new Error('No database configured. Set DSQL_ENDPOINT (AWS) or DATABASE_URL (local Postgres).');
}

/**
 * DSQL never blocks writers. If two writes touch the same row, the later one fails
 * with SQLSTATE 40001 and is expected to try again. (OC000 = same row, OC001 = the
 * table definition just changed.) Both are safe to retry for a single statement:
 * a failed commit changes nothing.
 */
export function isConflict(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '40001';
}

export interface RetryOptions {
  /** Total tries, including the first. */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { attempts = 4, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isConflict(err) || attempt >= attempts) throw err;
      // 25, 50, 100 ms, plus up to 50% jitter so colliding writers do not collide again together.
      const base = 25 * 2 ** (attempt - 1);
      await sleep(base + random() * base * 0.5);
    }
  }
}

export function createDb(env: Env = process.env, makeSigner?: SignerFactory): Db {
  const pool = new Pool(poolConfig(env, makeSigner));
  // An idle connection dropping must not crash the service.
  pool.on('error', (err) => console.error('database pool error:', err.message));

  return {
    query: (text, params) => withRetry(() => pool.query(text, params as any[])),
    transaction: (fn, opts) =>
      withRetry(async () => {
        const client = await pool.connect();
        let broken: Error | undefined; // a connection whose ROLLBACK failed is destroyed, not handed back to the pool
        try {
          await client.query('BEGIN');
          const out = await fn({ query: (text, params) => client.query(text, params as any[]) });
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK').catch((e) => { broken = e instanceof Error ? e : new Error(String(e)); });
          throw err;
        } finally {
          client.release(broken);
        }
      }, { attempts: 5, ...opts }),
    end: () => pool.end(),
  };
}
