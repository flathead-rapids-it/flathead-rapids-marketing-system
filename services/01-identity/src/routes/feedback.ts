// The Feedback box API.
//   POST /feedback                  { message, mood?, contact_ok?, context } any signed-in person. -> 201 { id }
//   GET  /feedback?status=&q=&limit=&before=   admin only -> { data: Entry[] } newest first, each with its current status
//   GET  /feedback/:id              admin only -> { data: { entry, actions } }
//   POST /feedback/:id/actions      admin only { status, action_taken?, link? } -> 201 { id }  (appended, never changed)
// Who sent it (id, name, email, roles) comes from the verified sign-in, never from the body. One person may send
// ENTRIES_PER_HOUR entries an hour. The tables only grow (no UPDATE or DELETE grant). Nothing here logs a body.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db as realDb } from '../db/client.js';
import { ENTRIES_PER_HOUR, STATUSES, cleanAction, cleanEntry, cleanText, isUuid, likeEscape } from '../feedback.js';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const authConfig = () => ({ tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! });
const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ code, message });

// The status of an entry is the status of its newest action. No action: 'new'.
const STATUS_SQL = `COALESCE((SELECT a.status FROM feedback_actions a WHERE a.feedback_id = e.id ORDER BY a.created_at DESC LIMIT 1), 'new')`;

export function createFeedbackRouter(db: Db = realDb): Router {
  const router = Router();
  const anyone = requireAuth(authConfig());
  const admin = requireAuth(authConfig(), 'admin');

  const handle = (fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error('feedback route failed', (e as Error)?.name); // name only, never the text
      fail(res, 500, 'INTERNAL', 'Something went wrong. Nothing was saved.');
    }
  };

  router.post('/', anyone, handle(async (req, res) => {
    const user = req.user as { oid: string; name?: string; email?: string; roles?: string[] };
    const parsed = cleanEntry(req.body, req.headers?.['user-agent']);
    if (!parsed.ok) return fail(res, 400, 'BAD_REQUEST', parsed.message);
    const { rows: recent } = await db.query(
      `SELECT COUNT(*) AS n FROM feedback_entries WHERE user_oid = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [user.oid]
    );
    if (Number(recent[0]?.n ?? 0) >= ENTRIES_PER_HOUR) {
      res.setHeader('Retry-After', '600');
      return fail(res, 429, 'RATE_LIMITED', 'That is a lot of feedback for one hour. Please try again a bit later.');
    }
    const e = parsed.entry;
    const { rows } = await db.query(
      `INSERT INTO feedback_entries (user_oid, user_name, user_email, user_roles, message, mood, contact_ok, page_url, route, context)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`,
      [
        user.oid,
        cleanText(user.name, 120) || null,
        cleanText(user.email, 200) || null,
        JSON.stringify((user.roles ?? []).filter((r) => typeof r === 'string').slice(0, 5)),
        e.message,
        e.mood,
        e.contact_ok,
        e.page_url || null,
        e.route || null,
        JSON.stringify(e.context),
      ]
    );
    res.status(201).json({ id: rows[0].id });
  }));

  router.get('/', admin, handle(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    if (status && !(STATUSES as readonly string[]).includes(status)) return fail(res, 400, 'BAD_REQUEST', 'Unknown status.');
    const q = typeof req.query.q === 'string' ? cleanText(req.query.q, 100) : '';
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? new Date(req.query.before).toISOString() : '';
    const params: unknown[] = [];
    const where: string[] = [];
    if (q) {
      params.push(`%${likeEscape(q)}%`);
      where.push(`(e.message ILIKE $${params.length} ESCAPE '\\' OR e.user_name ILIKE $${params.length} ESCAPE '\\' OR e.user_email ILIKE $${params.length} ESCAPE '\\' OR e.page_url ILIKE $${params.length} ESCAPE '\\' OR CAST(e.id AS TEXT) ILIKE $${params.length} ESCAPE '\\')`);
    }
    if (before) {
      params.push(before);
      where.push(`e.created_at < $${params.length}`);
    }
    params.push(limit);
    const { rows } = await db.query(
      `SELECT * FROM (
         SELECT e.id, e.created_at, e.user_name, e.user_email, e.mood, e.message, e.page_url, ${STATUS_SQL} AS status
         FROM feedback_entries e ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ) t ${status ? `WHERE t.status = '${status}'` : ''} ORDER BY t.created_at DESC LIMIT $${params.length}`,
      params
    );
    res.json({ data: rows });
  }));

  router.get('/:id', admin, handle(async (req, res) => {
    if (!isUuid(req.params.id)) return fail(res, 404, 'NOT_FOUND', 'Feedback not found');
    const { rows } = await db.query(
      `SELECT e.id, e.created_at, e.user_oid, e.user_name, e.user_email, e.user_roles, e.message, e.mood, e.contact_ok, e.page_url, e.route, e.context, ${STATUS_SQL} AS status
       FROM feedback_entries e WHERE e.id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return fail(res, 404, 'NOT_FOUND', 'Feedback not found');
    const { rows: actions } = await db.query(
      `SELECT id, created_at, actor_type, actor_name, status, action_taken, link FROM feedback_actions WHERE feedback_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({ data: { entry: rows[0], actions } });
  }));

  router.post('/:id/actions', admin, handle(async (req, res) => {
    if (!isUuid(req.params.id)) return fail(res, 404, 'NOT_FOUND', 'Feedback not found');
    const parsed = cleanAction(req.body);
    if (!parsed.ok) return fail(res, 400, 'BAD_REQUEST', parsed.message);
    const { rows: found } = await db.query('SELECT id FROM feedback_entries WHERE id = $1', [req.params.id]);
    if (!found[0]) return fail(res, 404, 'NOT_FOUND', 'Feedback not found');
    const user = req.user as { oid: string; name?: string };
    const { rows } = await db.query(
      `INSERT INTO feedback_actions (feedback_id, actor_type, actor_oid, actor_name, status, action_taken, link)
       VALUES ($1,'user',$2,$3,$4,$5,$6) RETURNING id`,
      [req.params.id, user.oid, cleanText(user.name, 120) || null, parsed.status, parsed.action_taken, parsed.link]
    );
    res.status(201).json({ id: rows[0].id });
  }));

  return router;
}
