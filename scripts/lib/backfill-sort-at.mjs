// Fills media_assets.sort_at (= COALESCE(captured_at, created_at)) for rows that have none.
// Aurora DSQL allows 3,000 changed rows per transaction (AWS docs: "Cluster quotas and database
// limits"), so each UPDATE touches at most MAX_BATCH rows and runs as its own transaction.
// Safe to run again: it only picks rows where sort_at IS NULL.
export const MAX_BATCH = 1000;
const NIL = '00000000-0000-0000-0000-000000000000';

/** Ids of rows with no sort_at, after `afterId`, in id order. */
export async function nextIds(db, afterId, size) {
  const { rows } = await db.query('SELECT id FROM media_assets WHERE sort_at IS NULL AND id > $1 ORDER BY id LIMIT $2', [afterId, size]);
  return rows.map((r) => r.id);
}

const isConflict = (err) => err?.code === '40001';

/** Returns { found, updated }. With apply=false nothing is written and found is the count in the first `max` rows. */
export async function backfillSortAt({ db, batchSize = 500, max = Infinity, apply = false, log = () => {} }) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) throw new Error(`batchSize must be 1-${MAX_BATCH}`);
  const out = { found: 0, updated: 0 };
  let after = NIL;
  while (out.found < max) {
    const ids = await nextIds(db, after, Math.min(batchSize, max - out.found));
    if (!ids.length) break;
    after = ids[ids.length - 1];
    out.found += ids.length;
    if (!apply) {
      log(`would set sort_at on ${ids.length} rows (ids ${ids[0]} .. ${after})`);
      continue;
    }
    const sql = `UPDATE media_assets SET sort_at = COALESCE(captured_at, created_at) WHERE sort_at IS NULL AND id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`;
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await db.query(sql, ids);
        out.updated += r.rowCount ?? ids.length;
        break;
      } catch (err) {
        if (!isConflict(err) || attempt >= 5) throw err; // DSQL asks writers to retry on a conflict
      }
    }
    log(`set sort_at on ${ids.length} rows (total ${out.updated})`);
  }
  return out;
}
