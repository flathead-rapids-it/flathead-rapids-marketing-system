// Makes library thumbnails for photos that have none. Pure of AWS setup so it can be tested:
// the caller passes the database, a way to read an original, and a way to make one thumbnail.
// Photos only, active only. Never reads or writes post images (asset_variants), never calls Rekognition.

/** Photos with no thumbnail row, after `afterId`, oldest id first. Keyset paging so a failing photo is not retried forever. */
export async function nextBatch(db, afterId, size) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key FROM media_assets m
       LEFT JOIN asset_thumbs t ON t.asset_id = m.id
      WHERE m.media_type = 'photo' AND m.status = 'active' AND t.asset_id IS NULL AND m.id > $1
      ORDER BY m.id LIMIT $2`,
    [afterId, size]
  );
  return rows;
}

const NIL = '00000000-0000-0000-0000-000000000000';

/**
 * Walks the missing thumbnails in batches. With apply=false it only counts and lists.
 * Returns { found, made, failed }. A failed photo is logged and skipped; the rest go on.
 */
export async function backfill({ db, readOriginal, makeThumb, batchSize = 25, max = Infinity, apply = false, log = () => {} }) {
  const out = { found: 0, made: 0, failed: 0 };
  let after = NIL;
  while (out.found < max) {
    const rows = await nextBatch(db, after, Math.min(batchSize, max - out.found));
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      out.found += 1;
      if (!apply) {
        log(`would make thumbs/${row.id}.jpg from ${row.storage_key}`);
        continue;
      }
      try {
        await makeThumb(row.id, await readOriginal(row.storage_key));
        out.made += 1;
        log(`ok    ${row.id}`);
      } catch (err) {
        out.failed += 1;
        log(`FAIL  ${row.id}: ${err?.message ?? err}`);
      }
    }
  }
  return out;
}
