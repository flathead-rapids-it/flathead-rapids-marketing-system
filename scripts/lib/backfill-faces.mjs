// Gives face IDs to Library photos that were never scanned. Pure of AWS setup so it can be tested:
// the caller passes the database and a function that scans one photo (services/06-asset-studio/src/faces.ts scanPhoto).
// Photos only, active only. A photo that has a face_scans row is never scanned again.

/** Rekognition price per call (IndexFaces or SearchFaces), USD. Check https://aws.amazon.com/rekognition/pricing/ before raising the budget. */
export const COST_PER_CALL = 0.001;
/** The most a run may spend without asking the owner. */
export const HARD_BUDGET_USD = 5;

const NIL = '00000000-0000-0000-0000-000000000000';

/** Active photos with no face_scans row, after `afterId`, oldest id first (keyset paging: a failing photo is not retried forever). */
export async function nextBatch(db, afterId, size) {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key FROM media_assets m
       LEFT JOIN face_scans s ON s.asset_id = m.id
      WHERE m.media_type = 'photo' AND m.status = 'active' AND s.asset_id IS NULL AND m.id > $1
      ORDER BY m.id LIMIT $2`,
    [afterId, size]
  );
  return rows;
}

/**
 * With apply=false it only lists. With apply=true it scans each photo and adds up the Rekognition calls it made;
 * it stops before the next photo once the spend reaches `budget` (never more than HARD_BUDGET_USD).
 * Returns { found, scanned, failed, faces, created, calls, spent, stopped }.
 */
export async function backfill({ db, scan, batchSize = 10, max = Infinity, budget = HARD_BUDGET_USD, apply = false, log = () => {} }) {
  const cap = Math.min(budget, HARD_BUDGET_USD);
  const out = { found: 0, scanned: 0, failed: 0, faces: 0, created: 0, calls: 0, spent: 0, stopped: null };
  let after = NIL;
  while (out.found < max) {
    const rows = await nextBatch(db, after, Math.min(batchSize, max - out.found));
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      if (apply && out.spent >= cap) {
        out.stopped = `budget of $${cap} reached`;
        return out;
      }
      out.found += 1;
      if (!apply) {
        log(`would scan ${row.id} (${row.storage_key})`);
        continue;
      }
      try {
        const r = await scan({ id: row.id, storage_key: row.storage_key });
        out.calls += r.calls;
        // The monthly cap (or the kill switch) says stop: do not walk the rest of the Library writing a paused row for each photo.
        if (r.status === 'budget_paused' || r.reason === 'disabled') {
          out.stopped = r.status === 'budget_paused' ? 'the monthly cap is reached' : 'face scanning is switched off';
          return out;
        }
        out.spent = out.calls * COST_PER_CALL;
        if (r.status === 'scanned') {
          out.scanned += 1;
          out.faces += r.faces;
          out.created += r.created;
        }
        log(`ok    ${row.id}: ${r.faces} faces, ${r.created} new`);
      } catch (err) {
        out.failed += 1;
        log(`FAIL  ${row.id}: ${err?.message ?? err}`);
      }
    }
  }
  return out;
}
