// Helpers for scripts/feedback.mjs: the agent's way to read Feedback entries and record what was done.
// Same rules as the portal API (services/01-identity/src/feedback.ts), kept small: five statuses, a short note, an http(s) link.
export const STATUSES = ['new', 'triaged', 'actioned', 'wont_do', 'duplicate'];
export const NOTE_MAX = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

// The status of an entry is the status of its newest action. No action: 'new'.
const STATUS_SQL = `COALESCE((SELECT a.status FROM feedback_actions a WHERE a.feedback_id = e.id ORDER BY a.created_at DESC LIMIT 1), 'new')`;

export function listQuery({ status, q, limit = 50 } = {}) {
  if (status && !STATUSES.includes(status)) throw new Error(`--status must be one of: ${STATUSES.join(', ')}`);
  const n = Math.min(200, Math.max(1, Number(limit) || 50));
  const params = [];
  let where = '';
  if (q) {
    params.push(`%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where = `WHERE (e.message ILIKE $1 ESCAPE '\\' OR e.user_name ILIKE $1 ESCAPE '\\' OR e.page_url ILIKE $1 ESCAPE '\\')`;
  }
  params.push(n);
  return {
    sql: `SELECT * FROM (SELECT e.id, e.created_at, e.user_name, e.mood, e.message, e.page_url, ${STATUS_SQL} AS status FROM feedback_entries e ${where}) t ${status ? `WHERE t.status = '${status}'` : ''} ORDER BY t.created_at DESC LIMIT $${params.length}`,
    params,
  };
}

export const showQueries = (id) => {
  if (!isUuid(id)) throw new Error('The feedback id must be a full id like 8e7c2f10-....');
  return {
    entry: { sql: `SELECT e.*, ${STATUS_SQL} AS status FROM feedback_entries e WHERE e.id = $1`, params: [id] },
    actions: { sql: 'SELECT id, created_at, actor_type, actor_name, status, action_taken, link FROM feedback_actions WHERE feedback_id = $1 ORDER BY created_at ASC', params: [id] },
  };
};

/** The INSERT for one agent action. Throws a plain message on bad input. */
export function actionInsert({ id, status, note, link, name = 'agent' }) {
  if (!isUuid(id)) throw new Error('The feedback id must be a full id like 8e7c2f10-....');
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of: ${STATUSES.join(', ')}`);
  const text = typeof note === 'string' ? note.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '';
  if (Array.from(text).length > NOTE_MAX) throw new Error(`--note must be at most ${NOTE_MAX} characters`);
  let url = null;
  if (typeof link === 'string' && link.trim()) {
    let u;
    try {
      u = new URL(link.trim());
    } catch {
      u = null;
    }
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || /[\s<>"']/.test(link) || link.length > 500) throw new Error('--link must be a web address starting with https://');
    url = u.toString();
  }
  return {
    sql: `INSERT INTO feedback_actions (feedback_id, actor_type, actor_name, status, action_taken, link) VALUES ($1,'agent',$2,$3,$4,$5) RETURNING id`,
    params: [id, String(name).slice(0, 60), status, text || null, url],
  };
}

/** One line per entry for a terminal. */
export function formatRow(r) {
  const when = new Date(r.created_at).toISOString().slice(0, 16).replace('T', ' ');
  const msg = String(r.message ?? '').replace(/\s+/g, ' ').slice(0, 90);
  return `${r.id}  ${when}  ${String(r.status).padEnd(8)}  ${String(r.mood ?? '-').padEnd(4)}  ${r.user_name ?? '?'}  ${r.page_url ?? ''}\n    ${msg}`;
}
