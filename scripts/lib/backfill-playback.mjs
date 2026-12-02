// Makes playback copies for videos that have none. Pure of AWS setup so it can be tested:
// the caller passes the database and a way to ask the playback Lambda to handle one video.
// Active videos only. Never changes an original.

/** Videos with no asset_playback row, after `afterId`, oldest id first. Keyset paging so a failing video is not retried forever. */
export async function nextBatch(db, afterId, size) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key, m.size_bytes FROM media_assets m
       LEFT JOIN asset_playback p ON p.asset_id = m.id
      WHERE m.media_type = 'video' AND m.status = 'active' AND p.asset_id IS NULL AND m.id > $1
      ORDER BY m.id LIMIT $2`,
    [afterId, size]
  );
  return rows;
}

const NIL = '00000000-0000-0000-0000-000000000000';

/** The same event Media Catalog sends, so the Lambda runs its normal path. */
export const syntheticEvent = (assetId) => ({ 'detail-type': 'catalog.asset.created', source: 'frys.catalog', detail: { asset_id: assetId, media_type: 'video' } });

/**
 * Walks the missing playback copies one video at a time. With apply=false it only counts and lists.
 * `invoke(assetId)` returns the Lambda's answer ('remux', 'reencode' or 'skipped') or throws.
 * Returns { found, made, failed }. A failed video is logged and skipped; the rest go on.
 */
export async function backfill({ db, invoke, batchSize = 10, max = Infinity, apply = false, log = () => {} }) {
  const out = { found: 0, made: 0, failed: 0 };
  let after = NIL;
  while (out.found < max) {
    const rows = await nextBatch(db, after, Math.min(batchSize, max - out.found));
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      out.found += 1;
      if (!apply) {
        log(`would make playback/${row.id}.mp4 from ${row.storage_key} (${row.size_bytes ?? '?'} bytes)`);
        continue;
      }
      try {
        const result = await invoke(row.id);
        out.made += 1;
        log(`ok    ${row.id} ${result}`);
      } catch (err) {
        out.failed += 1;
        log(`FAIL  ${row.id}: ${err?.message ?? err}`);
      }
    }
  }
  return out;
}
