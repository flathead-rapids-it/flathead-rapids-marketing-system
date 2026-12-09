// Saved views (Library DAM, design 3.3): a name plus the Library address-bar query string.
// Loading a view sets the URL, so a view is also a link. Personal, or shared with the team.
//   GET    /views            my views and the team's shared ones
//   POST   /views            { name, query, shared? }   at most 30 per person
//   PATCH  /views/:id        { name?, query?, shared? } owner or admin
//   DELETE /views/:id        owner or admin
// The server stores the query as text and never runs it. The portal drops params it does not know
// and hidden=1 for people who are not admins, when it loads a view.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { TEAM, UUID_RE, authConfig, isAdmin } from '../shared.js';

export const viewsRouter = Router();

export const MAX_VIEWS_PER_PERSON = 30;
export const MAX_NAME = 60;
export const MAX_QUERY = 1000;

const bad = (res: any, message: string, code = 'BAD_REQUEST') => res.status(400).json({ code, message });
const notFound = (res: any) => res.status(404).json({ code: 'NOT_FOUND', message: 'View not found' });
const COLS = 'id, name, query, owner_oid, owner_name, shared, created_at, updated_at';

function cleanName(v: unknown): string | { error: string } {
  if (typeof v !== 'string') return { error: 'name must be text' };
  const t = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!t) return { error: 'name cannot be empty' };
  if (t.length > MAX_NAME) return { error: `name can be at most ${MAX_NAME} characters` };
  return t;
}

/** "?a=1&b=2" or "a=1&b=2" becomes "a=1&b=2". Anything that is not a plain query string is refused. */
function cleanQuery(v: unknown): string | { error: string } {
  if (typeof v !== 'string') return { error: 'query must be text' };
  const q = v.trim().replace(/^\?/, '');
  if (q.length > MAX_QUERY) return { error: `query can be at most ${MAX_QUERY} characters` };
  if (/[\s#]|[\u0000-\u001f]/.test(q)) return { error: 'query must be a URL query string, like type=photo&sort=name' };
  return q;
}

const mine = (req: any) => String(req.user?.oid ?? '');
const present = (r: any, req: any) => ({ ...r, mine: r.owner_oid === mine(req) });

viewsRouter.get('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const { rows } = await db.query(`SELECT ${COLS} FROM saved_views WHERE owner_oid = $1 OR shared = TRUE ORDER BY name, id LIMIT 200`, [mine(req)]);
  res.json({ data: rows.map((r) => present(r, req)) });
});

viewsRouter.post('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const name = cleanName(req.body?.name);
  if (typeof name !== 'string') return bad(res, name.error);
  const query = cleanQuery(req.body?.query ?? '');
  if (typeof query !== 'string') return bad(res, query.error);
  if (req.body?.shared !== undefined && typeof req.body.shared !== 'boolean') return bad(res, 'shared must be true or false');
  const { rows: n } = await db.query('SELECT COUNT(*) AS n FROM saved_views WHERE owner_oid = $1', [mine(req)]);
  if (Number(n[0]?.n ?? 0) >= MAX_VIEWS_PER_PERSON) return bad(res, `You can keep at most ${MAX_VIEWS_PER_PERSON} saved views. Delete one first.`, 'LIMIT');
  const { rows } = await db.query(
    `INSERT INTO saved_views (name, query, owner_oid, owner_name, shared) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [name, query, mine(req), req.user?.name ?? null, req.body?.shared === true]
  );
  res.status(201).json(present(rows[0], req));
});

async function load(req: any, res: any) {
  if (!UUID_RE.test(req.params.id)) return void notFound(res);
  const { rows } = await db.query(`SELECT ${COLS} FROM saved_views WHERE id = $1`, [req.params.id]);
  const v = rows[0];
  // A personal view of someone else does not exist for you.
  if (!v || (!v.shared && v.owner_oid !== mine(req) && !isAdmin(req))) return void notFound(res);
  if (v.owner_oid !== mine(req) && !isAdmin(req)) return void res.status(403).json({ code: 'FORBIDDEN', message: 'Only the owner or an admin can change a shared view' });
  return v;
}

viewsRouter.patch('/:id', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const body = req.body ?? {};
  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.name !== undefined) {
    const name = cleanName(body.name);
    if (typeof name !== 'string') return bad(res, name.error);
    params.push(name);
    sets.push(`name = $${params.length}`);
  }
  if (body.query !== undefined) {
    const query = cleanQuery(body.query);
    if (typeof query !== 'string') return bad(res, query.error);
    params.push(query);
    sets.push(`query = $${params.length}`);
  }
  if (body.shared !== undefined) {
    if (typeof body.shared !== 'boolean') return bad(res, 'shared must be true or false');
    params.push(body.shared);
    sets.push(`shared = $${params.length}`);
  }
  if (!sets.length) return bad(res, 'Send name, query or shared');
  const v = await load(req, res);
  if (!v) return;
  params.push(v.id);
  const { rows } = await db.query(`UPDATE saved_views SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING ${COLS}`, params);
  res.json(present(rows[0], req));
});

viewsRouter.delete('/:id', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const v = await load(req, res);
  if (!v) return;
  await db.query('DELETE FROM saved_views WHERE id = $1', [v.id]);
  res.status(204).end();
});
