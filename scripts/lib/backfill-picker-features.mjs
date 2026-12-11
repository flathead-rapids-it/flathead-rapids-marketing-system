// Computes picker features (size, sharpness, light, colour, near-duplicate hash) for Library photos that have none.
// Pure of AWS setup so it can be tested: the caller passes the database and a function that does one photo
// (services/06-asset-studio/src/picker-features.ts featurePhoto). Photos only, active only. No cost: local sharp work.

const NIL = '00000000-0000-0000-0000-000000000000';

/** Active photos with no features row, after `afterId`, id order (keyset paging: a failing photo is not retried forever). */
export async function nextBatch(db, afterId, size) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key FROM media_assets m
       LEFT JOIN asset_picker_features f ON f.asset_id = m.id
      WHERE m.media_type = 'photo' AND m.status = 'active' AND f.asset_id IS NULL AND m.id > $1
      ORDER BY m.id LIMIT $2`,
    [afterId, size]
  );
  return rows;
}

/**
 * With apply=false it only lists. With apply=true it runs `compute` on each photo.
 * Returns { found, done, failed, ms } where ms is the total time spent in `compute`.
 */
export async function backfill({ db, compute, batchSize = 10, max = Infinity, apply = false, log = () => {}, now = () => Date.now() }) {
  const out = { found: 0, done: 0, failed: 0, ms: 0 };
  let after = NIL;
  while (out.found < max) {
    const rows = await nextBatch(db, after, Math.min(batchSize, max - out.found));
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      out.found += 1;
      if (!apply) {
        log(`would compute ${row.id} (${row.storage_key})`);
        continue;
      }
      const t0 = now();
      try {
        await compute({ id: row.id, storage_key: row.storage_key });
        out.done += 1;
        log(`ok    ${row.id}`);
      } catch (err) {
        out.failed += 1;
        log(`FAIL  ${row.id}: ${err?.message ?? err}`);
      }
      out.ms += now() - t0;
    }
  }
  return out;
}
