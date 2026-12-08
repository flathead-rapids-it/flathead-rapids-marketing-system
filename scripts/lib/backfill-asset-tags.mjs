// Library DAM D1 backfills for the catalog (media_assets), in small steps. Each statement is its own transaction.
// Aurora DSQL allows 3,000 changed rows per transaction (AWS docs: "Cluster quotas and database limits"),
// so no statement writes more than MAX_ROWS (1,000) rows.
//   tags: copies media_assets.tags (JSON list) into tags + asset_tags (source 'auto'). Safe to run again, and
//         it repairs a photo whose links were not written (for example after a failed Lambda write).
//   keys: sets rating = 0 and name_sort where they are NULL (needed before D2 can sort by rating or name).
// Dry run by default: nothing is written unless apply is true.
export const MAX_ROWS = 1000;
const NIL = '00000000-0000-0000-0000-000000000000';
const isConflict = (err) => err?.code === '40001';

/** Same rules as services/05-media-catalog/src/tags.ts: trim, single spaces, lowercase, 1 to 60 characters. */
export function normalizeName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  return name && name.length <= 60 ? name : null;
}

async function retrying(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isConflict(err) || attempt >= 5) throw err; // DSQL asks writers to retry on a conflict
    }
  }
}

const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

async function pageOfAssets(db, after, size, where = 'TRUE') {
  const { rows } = await db.query(`SELECT id, tags FROM media_assets WHERE ${where} AND id > $1 ORDER BY id LIMIT $2`, [after, size]);
  return rows;
}

/** Returns { assets, tags_created, links_created }. With apply=false the counts are what would be written. */
export async function backfillTags({ db, batchSize = 100, max = Infinity, apply = false, log = () => {} }) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_ROWS) throw new Error(`batchSize must be 1-${MAX_ROWS}`);
  const out = { assets: 0, tags_created: 0, links_created: 0 };
  let after = NIL;
  const counted = new Set(); // dry run: a missing tag is counted once, not once per batch
  while (out.assets < max) {
    const rows = await pageOfAssets(db, after, Math.min(batchSize, max - out.assets));
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    out.assets += rows.length;

    const wanted = new Map(); // asset id -> set of names
    for (const r of rows) {
      const names = new Set((Array.isArray(r.tags) ? r.tags : []).map(normalizeName).filter(Boolean));
      if (names.size) wanted.set(r.id, names);
    }
    const allNames = [...new Set([...wanted.values()].flatMap((s) => [...s]))];
    if (!allNames.length) continue;

    const known = new Map();
    for (let i = 0; i < allNames.length; i += MAX_ROWS) {
      const part = allNames.slice(i, i + MAX_ROWS);
      const { rows: found } = await db.query(`SELECT id, name FROM tags WHERE name IN (${marks(part.length)})`, part);
      for (const f of found) known.set(f.name, f.id);
    }
    const missing = allNames.filter((n) => !known.has(n));
    out.tags_created += missing.filter((n) => !counted.has(n)).length;
    missing.forEach((n) => counted.add(n));
    if (apply && missing.length) {
      for (let i = 0; i < missing.length; i += MAX_ROWS) {
        const part = missing.slice(i, i + MAX_ROWS);
        const params = part.flatMap((n) => [n, n]);
        const values = part.map((_, k) => `($${2 * k + 1}, $${2 * k + 2}, 'backfill')`).join(', ');
        await retrying(() => db.query(`INSERT INTO tags (name, label, created_by) VALUES ${values} ON CONFLICT (name) DO NOTHING`, params));
      }
      for (let i = 0; i < allNames.length; i += MAX_ROWS) {
        const part = allNames.slice(i, i + MAX_ROWS);
        const { rows: found } = await db.query(`SELECT id, name FROM tags WHERE name IN (${marks(part.length)})`, part);
        for (const f of found) known.set(f.name, f.id);
      }
    }

    // Links that exist already are not counted again (and not written again).
    const have = new Set();
    const ids = [...wanted.keys()];
    for (let i = 0; i < ids.length; i += MAX_ROWS) {
      const part = ids.slice(i, i + MAX_ROWS);
      const { rows: links } = await db.query(`SELECT asset_id, tag_id FROM asset_tags WHERE asset_id IN (${marks(part.length)})`, part);
      for (const l of links) have.add(`${l.asset_id}|${l.tag_id}`);
    }
    const pairs = [];
    for (const [assetId, names] of wanted) {
      for (const n of names) {
        const tagId = known.get(n);
        if (!tagId) {
          pairs.push([assetId, null]); // dry run: tag not made yet, so the link is new for sure
          continue;
        }
        if (!have.has(`${assetId}|${tagId}`)) pairs.push([assetId, tagId]);
      }
    }
    out.links_created += pairs.length;
    if (apply) {
      for (let i = 0; i < pairs.length; i += MAX_ROWS) {
        const part = pairs.slice(i, i + MAX_ROWS);
        const params = part.flatMap(([a, t]) => [a, t]);
        const values = part.map((_, k) => `($${2 * k + 1}, $${2 * k + 2}, 'auto', 'backfill')`).join(', ');
        await retrying(() => db.query(`INSERT INTO asset_tags (asset_id, tag_id, source, created_by) VALUES ${values} ON CONFLICT (asset_id, tag_id) DO NOTHING`, params));
      }
    }
    log(`${apply ? 'linked' : 'would link'} ${pairs.length} (assets up to ${after})`);
  }
  return out;
}

/** Returns { found, updated }: photos with rating or name_sort NULL. */
export async function backfillKeys({ db, batchSize = 500, max = Infinity, apply = false, log = () => {} }) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_ROWS) throw new Error(`batchSize must be 1-${MAX_ROWS}`);
  const out = { found: 0, updated: 0 };
  let after = NIL;
  while (out.found < max) {
    const { rows } = await db.query('SELECT id FROM media_assets WHERE (rating IS NULL OR name_sort IS NULL) AND id > $1 ORDER BY id LIMIT $2', [after, Math.min(batchSize, max - out.found)]);
    if (!rows.length) break;
    const ids = rows.map((r) => r.id);
    after = ids[ids.length - 1];
    out.found += ids.length;
    if (!apply) {
      log(`would set rating and name_sort on ${ids.length} rows (ids ${ids[0]} .. ${after})`);
      continue;
    }
    const sql = `UPDATE media_assets SET rating = COALESCE(rating, 0), name_sort = COALESCE(name_sort, LEFT(LOWER(COALESCE(original_name, '')), 200)) WHERE id IN (${marks(ids.length)})`;
    const r = await retrying(() => db.query(sql, ids));
    out.updated += r.rowCount ?? ids.length;
    log(`set rating and name_sort on ${ids.length} rows (total ${out.updated})`);
  }
  return out;
}

/**
 * Read-only check. Compares the JSON copy with the links, photo by photo, and counts NULL sort keys.
 * Returns { assets, only_json, only_links, mismatched_assets, examples, null_rating, null_name_sort, sorts_ready }.
 */
export async function checkAssetTags({ db, batchSize = 500, exampleLimit = 10 }) {
  const out = { assets: 0, only_json: 0, only_links: 0, mismatched_assets: 0, examples: [], null_rating: 0, null_name_sort: 0, sorts_ready: false };
  let after = NIL;
  for (;;) {
    const rows = await pageOfAssets(db, after, batchSize);
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    out.assets += rows.length;
    const ids = rows.map((r) => r.id);
    const { rows: links } = await db.query(
      `SELECT a.asset_id, t.name FROM asset_tags a JOIN tags t ON t.id = a.tag_id WHERE a.asset_id IN (${marks(ids.length)})`,
      ids
    );
    const byAsset = new Map();
    for (const l of links) byAsset.set(l.asset_id, (byAsset.get(l.asset_id) ?? new Set()).add(l.name));
    for (const r of rows) {
      const json = new Set((Array.isArray(r.tags) ? r.tags : []).map(normalizeName).filter(Boolean));
      const linked = byAsset.get(r.id) ?? new Set();
      const onlyJson = [...json].filter((n) => !linked.has(n));
      const onlyLinks = [...linked].filter((n) => !json.has(n));
      out.only_json += onlyJson.length;
      out.only_links += onlyLinks.length;
      if (onlyJson.length || onlyLinks.length) {
        out.mismatched_assets++;
        if (out.examples.length < exampleLimit) out.examples.push({ id: r.id, only_json: onlyJson, only_links: onlyLinks });
      }
    }
  }
  const { rows } = await db.query('SELECT COUNT(*) FILTER (WHERE rating IS NULL) AS r, COUNT(*) FILTER (WHERE name_sort IS NULL) AS n FROM media_assets');
  out.null_rating = Number(rows[0]?.r ?? 0);
  out.null_name_sort = Number(rows[0]?.n ?? 0);
  out.sorts_ready = out.null_rating === 0 && out.null_name_sort === 0;
  return out;
}
