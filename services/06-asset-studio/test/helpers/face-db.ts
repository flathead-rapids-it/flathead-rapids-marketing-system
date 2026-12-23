// An in-memory Postgres (PGlite) with the Studio's REAL migrations applied, shaped like @frys/db's Db.
// It is not Aurora DSQL, so two things are added on purpose:
//  - the 3,000-row limit: a statement, or a transaction, that changes more than 3,000 rows throws (code 'DSQL_ROWS').
//    Real DSQL counts index entries too, so this is the lenient side. Code that passes here is not proven on DSQL.
//  - a way to make the next COMMIT fail with 40001, to test the whole-transaction retry (failNextCommits).
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { withRetry, type Db, type TxQuery } from '@frys/db';

const MIGRATIONS = path.join(__dirname, '../../src/db/migrations');
export const DSQL_ROW_LIMIT = 3000;

export interface FaceTestDb extends Db {
  pg: PGlite;
  /** The next n transactions fail with SQLSTATE 40001 after their body ran (like a DSQL write conflict at commit). */
  failNextCommits(n: number): void;
  /** How many times a transaction body started (a retry counts again). */
  txStarts(): number;
  /** Empties every table. */
  reset(): Promise<void>;
}

const isWrite = (sql: string) => /^\s*(insert|update|delete)/i.test(sql);

export async function newFaceTestDb(): Promise<FaceTestDb> {
  const pg = new PGlite();
  // The Library's own table, only the columns Studio reads. Catalog owns the real one.
  await pg.exec(`CREATE TABLE media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), media_type TEXT NOT NULL DEFAULT 'photo', status TEXT NOT NULL DEFAULT 'active',
    storage_key TEXT NOT NULL DEFAULT 'k', title TEXT, original_name TEXT, sort_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    tags JSONB NOT NULL DEFAULT '[]'::jsonb, captured_at TIMESTAMPTZ, rating INTEGER, flag TEXT)`);
  // Every Studio migration, in order (they only create Studio's own tables).
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql') && x.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  }

  let failCommits = 0;
  let starts = 0;
  const count = (r: { affectedRows?: number }, sql: string, used: { n: number }) => {
    if (!isWrite(sql)) return;
    used.n += r.affectedRows ?? 0;
    if (used.n > DSQL_ROW_LIMIT) throw Object.assign(new Error(`more than ${DSQL_ROW_LIMIT} rows changed in one transaction`), { code: 'DSQL_ROWS' });
  };
  const run = async (sql: string, params: unknown[] | undefined, used: { n: number }, q: { query: (s: string, p?: any[]) => Promise<any> }) => {
    const r = await q.query(sql, params as any[]);
    count(r, sql, used);
    return { ...r, rowCount: r.affectedRows ?? r.rows.length } as any;
  };

  const db: FaceTestDb = {
    pg,
    query: (sql, params) => run(sql, params, { n: 0 }, pg),
    transaction: <T>(fn: (tx: TxQuery) => Promise<T>) =>
      withRetry(
        () =>
          pg.transaction(async (tx) => {
            starts++;
            const used = { n: 0 };
            const out = await fn({ query: (sql, params) => run(sql, params, used, tx) });
            if (failCommits > 0) {
              failCommits--;
              throw Object.assign(new Error('change conflicts with another transaction (OC000)'), { code: '40001' });
            }
            return out;
          }),
        { attempts: 5, sleep: async () => {} }
      ),
    failNextCommits: (n) => void (failCommits = n),
    txStarts: () => starts,
    reset: async () => {
      for (const t of ['faces', 'face_detections', 'face_scans', 'face_merges', 'face_group_person', 'face_not_same', 'face_ops', 'face_op_groups', 'face_vectors', 'face_spend', 'face_flags', 'face_group_suggestion', 'face_erasures', 'media_assets', 'asset_dup_links', 'asset_picker_features', 'asset_thumbs', 'asset_variants', 'asset_playback']) {
        await pg.exec(`DELETE FROM ${t}`);
      }
      failCommits = 0;
      starts = 0;
    },
    end: () => pg.close(),
  };
  return db;
}
