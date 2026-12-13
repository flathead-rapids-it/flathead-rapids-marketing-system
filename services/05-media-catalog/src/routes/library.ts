// Library search and facets (Library DAM, design 3.2). GET /assets stays as it is for old portal tabs.
//   GET /library/search  filters, tag all/any/not, sort, direction, cursor paging (v2 cursor, see src/search/cursor.ts)
//   GET /library/facets  counts for the same filters, and which sorts are ready
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { TEAM, authConfig, isAdmin, withThumbs } from '../shared.js';
import { SORTS, decodeSearchCursor, encodeSearchCursor } from '../search/cursor.js';
import { buildWhere, parseSearch, type Filters } from '../search/query.js';
import { notHiddenDuplicate, withDuplicateInfo } from '../duplicates.js';

export const libraryRouter = Router();

const bad = (res: any, message: string) => res.status(400).json({ code: 'BAD_REQUEST', message });

const COLUMNS =
  'id, media_type, storage_key, original_name, mime_type, size_bytes, title, description, tags, rating, flag, uploaded_by, uploader_name, uploader_contact_kind, uploader_contact, status, captured_at, created_at, updated_at';

libraryRouter.get('/search', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const parsed = parseSearch(req.query);
  if (!parsed.ok) return bad(res, parsed.message);
  const f = parsed.filters;
  if (f.hidden && !isAdmin(req)) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can see hidden photos' });

  const spec = SORTS[f.sort];
  const after = req.query.cursor === undefined ? null : decodeSearchCursor(String(req.query.cursor));
  if (req.query.cursor !== undefined && (!after || after.s !== f.sort || after.d !== f.dir)) return bad(res, 'cursor is not valid for this list');

  const where = await buildWhere(f);
  if (where.empty) return res.json({ data: [], next_cursor: null });
  const { conditions, params } = where;
  // A row with no value for the sort key cannot be paged ((key, id) < (...) is NULL), so it is left out.
  // The name and rating sorts are offered only when /library/facets says sorts_ready (no NULL keys left).
  conditions.push(`${spec.col} IS NOT NULL`);
  const cmp = f.dir === 'desc' ? '<' : '>';
  if (after) {
    params.push(after.k, after.id);
    conditions.push(`(${spec.col}, id) ${cmp} ($${params.length - 1}::${spec.type}, $${params.length}::uuid)`);
  }
  params.push(f.limit + 1);
  const dir = f.dir === 'desc' ? 'DESC' : 'ASC';
  const { rows: found } = await db.query(
    `SELECT ${COLUMNS}, ${spec.col}::text AS cursor_key FROM media_assets WHERE ${conditions.join(' AND ')} ORDER BY ${spec.col} ${dir}, id ${dir} LIMIT $${params.length}`,
    params
  );
  const more = found.length > f.limit;
  const page = found.slice(0, f.limit);
  const last = page[page.length - 1];
  const next_cursor = more && last ? encodeSearchCursor({ s: f.sort, d: f.dir, k: last.cursor_key, id: last.id }) : null;
  res.json({ data: await withDuplicateInfo(await withThumbs(page.map(({ cursor_key, ...row }) => row))), next_cursor });
});

// The people who sent photos, for the Library's "Uploaded by" picker. One row per (name, contact) pair, so one email with two
// names, or one name with two emails, are separate rows. name and contact are '' on photos from before tracking.
// shortcut: counts are for live photos only, ignore the other filters, and the list stops at 1000 pairs.
libraryRouter.get('/uploaders', requireAuth(authConfig, TEAM), async (_req: any, res) => {
  const { rows } = await db.query(
    `SELECT COALESCE(uploader_name, '') AS name, COALESCE(uploader_contact, '') AS contact, MAX(uploader_contact_kind) AS kind, COUNT(*) AS n
       FROM media_assets WHERE status = 'active' GROUP BY 1, 2 ORDER BY LOWER(COALESCE(uploader_name, '')), 2 LIMIT 1000`
  );
  res.json({ data: rows.map((r) => ({ name: r.name, contact: r.contact, kind: r.kind ?? null, count: Number(r.n) })) });
});

// Facets cost a grouped pass over the filtered photos, so the portal asks only when the filter sheet is open.
// shortcut: the cache is per Lambda instance and keyed by the filters, so it helps only repeat opens (30 s).
const TTL_MS = 30_000;
const MAX_CACHE = 50;
const cache = new Map<string, { at: number; body: unknown }>();

const filterKey = (f: Filters, admin: boolean) => JSON.stringify({ ...f, sort: undefined, dir: undefined, limit: undefined, admin });

libraryRouter.get('/facets', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const parsed = parseSearch(req.query);
  if (!parsed.ok) return bad(res, parsed.message);
  const f = parsed.filters;
  if (f.hidden && !isAdmin(req)) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can see hidden photos' });

  const key = filterKey(f, isAdmin(req));
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return res.json(hit.body);

  const where = await buildWhere(f);
  const hasTagFilter = f.tags.length > 0 || f.not_tags.length > 0 || f.no_tags;
  const noFilter = !hasTagFilter && !f.q && !f.media_type && !f.uploader && f.uploader_name === undefined && f.uploader_contact === undefined && !f.collection && !f.from && !f.to && f.rating_min === undefined && !f.flag && !f.duplicates;

  const counts = { total: 0, by_type: {} as Record<string, number>, by_rating: {} as Record<string, number>, by_flag: {} as Record<string, number> };
  if (!where.empty) {
    const { rows } = await db.query(
      `SELECT media_type, COALESCE(rating, 0) AS rating, COALESCE(flag, 'none') AS flag, COUNT(*) AS n FROM media_assets WHERE ${where.conditions.join(' AND ')} GROUP BY 1, 2, 3`,
      where.params
    );
    for (const r of rows) {
      const n = Number(r.n);
      counts.total += n;
      counts.by_type[r.media_type] = (counts.by_type[r.media_type] ?? 0) + n;
      counts.by_rating[String(r.rating)] = (counts.by_rating[String(r.rating)] ?? 0) + n;
      counts.by_flag[r.flag] = (counts.by_flag[r.flag] ?? 0) + n;
    }
  }

  // Top tags only with no other filter. With a filter, the portal shows "n results" and no tag counts
  // (a count per tag inside a filtered set is a join over the whole set on every open).
  let tags: { name: string; label: string; count: number }[] | null = null;
  if (noFilter && !f.hidden) {
    const { rows } = await db.query(
      `SELECT t.name, t.label, COUNT(*) AS n FROM asset_tags l JOIN tags t ON t.id = l.tag_id JOIN media_assets a ON a.id = l.asset_id AND a.status = 'active'
        WHERE t.merged_into IS NULL AND ${notHiddenDuplicate('a.id')} GROUP BY t.name, t.label ORDER BY n DESC, t.name LIMIT 30`
    );
    tags = rows.map((r) => ({ name: r.name, label: r.label, count: Number(r.n) }));
  }

  // sorts_ready: the name and rating sorts need a value on every active photo.
  const { rows: gaps } = await db.query(
    "SELECT SUM(CASE WHEN rating IS NULL THEN 1 ELSE 0 END) AS no_rating, SUM(CASE WHEN name_sort IS NULL THEN 1 ELSE 0 END) AS no_name FROM media_assets WHERE status = 'active'"
  );
  const noRating = Number(gaps[0]?.no_rating ?? 0);
  const noName = Number(gaps[0]?.no_name ?? 0);

  const body = { ...counts, tags, sorts_ready: { name: noName === 0, rating: noRating === 0 } };
  if (cache.size >= MAX_CACHE) cache.clear();
  cache.set(key, { at: Date.now(), body });
  res.json(body);
});
