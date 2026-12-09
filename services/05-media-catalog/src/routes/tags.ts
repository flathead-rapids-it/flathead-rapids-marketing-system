// Tags (Library DAM, design 3.1): list with counts, create, rename.
// Merge is not here (admin script, later). Names are normalized by src/tags.ts.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { TEAM, UUID_RE, authConfig } from '../shared.js';
import { InvalidTagError, TAG_KINDS, normalizeTagName, resolveTags, tagLabel } from '../tags.js';


export const tagsRouter = Router();

// Counts come from GROUP BY, never from a counter column (a hot counter row would conflict in DSQL).
// shortcut: 30 s cache per Lambda instance, like the stats bar. It is dropped on a write on the same instance.
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; body: unknown }>();
export const clearTagCache = () => cache.clear();

const bad = (res: any, message: string, code = 'BAD_REQUEST') => res.status(400).json({ code, message });

// GET /tags?q=prefix&limit=200 — tags with how many visible photos use each. Most used first.
tagsRouter.get('/', requireAuth(authConfig, TEAM), async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '200'), 10) || 200, 1), 500);
  const key = `${q}|${limit}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return res.json(hit.body);

  const params: unknown[] = [];
  let where = 't.merged_into IS NULL';
  if (q) {
    // Typed wildcards match literally.
    params.push(`${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where += ` AND t.name LIKE $${params.length}`;
  }
  params.push(limit);
  const { rows } = await db.query(
    `SELECT t.id, t.name, t.label, t.kind, COALESCE(c.n, 0) AS count
       FROM tags t
       LEFT JOIN (SELECT a.tag_id, COUNT(*) AS n FROM asset_tags a JOIN media_assets m ON m.id = a.asset_id WHERE m.status = 'active' GROUP BY a.tag_id) c ON c.tag_id = t.id
      WHERE ${where} ORDER BY count DESC, t.name LIMIT $${params.length}`,
    params
  );
  const body = { data: rows.map((r) => ({ ...r, count: Number(r.count) })) };
  cache.set(key, { at: Date.now(), body });
  res.json(body);
});

// POST /tags { name, kind? } — 201 for a new tag, 200 with the existing one when the name is already there.
tagsRouter.post('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  let label: string, name: string;
  try {
    label = tagLabel(req.body?.name);
    name = normalizeTagName(label);
  } catch (err) {
    if (err instanceof InvalidTagError) return bad(res, err.message);
    throw err;
  }
  const kind = req.body?.kind ?? 'free';
  if (!TAG_KINDS.includes(kind)) return bad(res, `kind must be one of ${TAG_KINDS.join(', ')}`);

  const [existing] = await resolveTags([{ name, label }], { create: false });
  if (existing) return res.status(200).json(await describe(existing.id));

  await db.query('INSERT INTO tags (name, label, kind, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING', [name, label, kind, req.user.oid]);
  const [created] = await resolveTags([{ name, label }], { create: false });
  clearTagCache();
  res.status(201).json(await describe(created.id));
});

// PATCH /tags/:id { label?, kind? } — change how a tag is shown. The name (what filters match) stays.
tagsRouter.patch('/:id', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Tag not found' });
  const { label, kind } = req.body ?? {};
  if (label === undefined && kind === undefined) return bad(res, 'Send label or kind');
  if (kind !== undefined && !TAG_KINDS.includes(kind)) return bad(res, `kind must be one of ${TAG_KINDS.join(', ')}`);

  const { rows } = await db.query('SELECT id, name, label, kind, merged_into FROM tags WHERE id = $1', [req.params.id]);
  const tag = rows[0];
  if (!tag) return res.status(404).json({ code: 'NOT_FOUND', message: 'Tag not found' });
  if (tag.merged_into) return res.status(409).json({ code: 'TAG_MERGED', message: 'This tag was merged into another one', merged_into: tag.merged_into });

  let newLabel = tag.label;
  if (label !== undefined) {
    try {
      newLabel = tagLabel(label);
    } catch (err) {
      if (err instanceof InvalidTagError) return bad(res, err.message);
      throw err;
    }
    // shortcut: a rename changes capitals and spaces only. A different word needs a merge, because every
    // photo keeps a JSON copy of the name. Upgrade: rewrite the copies in chunks of 1,000 (3,000-row limit).
    if (normalizeTagName(newLabel) !== tag.name) {
      return bad(res, `A rename can only change capital letters and spaces. To turn "${tag.name}" into another word, create that tag and merge.`, 'NAME_CHANGE');
    }
  }
  await db.query('UPDATE tags SET label = $1, kind = $2 WHERE id = $3', [newLabel, kind ?? tag.kind, tag.id]);
  clearTagCache();
  res.json(await describe(tag.id));
});

async function describe(id: string) {
  const { rows } = await db.query('SELECT id, name, label, kind, created_at FROM tags WHERE id = $1', [id]);
  return rows[0];
}
