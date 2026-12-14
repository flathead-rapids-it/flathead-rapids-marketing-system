// Transaction helper with whole-transaction retry.
//
// Aurora DSQL never blocks writers. If two transactions write the same row, the later one fails (usually at
// COMMIT) with SQLSTATE 40001 and must run again from the start. @frys/db retries a single statement only,
// so multi-statement work goes through here.
//
// Rules for `fn`:
//  - It may run more than once. Do no side effect outside the database inside it (no email, no queue).
//  - Keep it under 3,000 row writes (the DSQL limit, index entries count) and well under 5 minutes.
//    Real limits read from the DSQL quotas page, 2026-12-13. This service stays far below: a transaction here
//    touches a handful of rows (MAX_ADDRESSES_PER_PERSON caps the widest one).
//  - DSQL uses snapshot isolation, so two transactions that only READ the same rows do not conflict. A rule
//    like "one open row" must also WRITE a row both transactions share. Use touchPerson() for that.
import { withRetry, type RetryOptions } from '@frys/db';
import type { Queryable, Store } from './db.js';

export async function inTransaction<T>(store: Store, fn: (q: Queryable) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  return withRetry(async () => {
    const conn = await store.connect();
    try {
      await conn.query('BEGIN');
      const out = await fn(conn);
      await conn.query('COMMIT');
      return out;
    } catch (err) {
      await conn.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }, { attempts: 5, ...opts });
}

/** A person has at most this many addresses, so one transaction that touches them all stays tiny. */
export const MAX_ADDRESSES_PER_PERSON = 25;
export const MAX_PHONES_PER_PERSON = 5;
