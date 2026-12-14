// Saved segments: a name, a deliver_to and a rule (data model v3, 5.1). The rule is checked on save (unknown fields refused,
// team, season and group must exist). The day (as_of) is never saved: it is chosen when the audience is previewed or sent.
import { Router } from 'express';
import { actorOf, staff } from '../../lib/auth.js';
import { DELIVER_TO, parseRule, type Rule } from '../../lib/audience.js';
import { getStore } from '../../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js';
import { h, paging } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, bool, oneOf, onlyKeys, text } from '../../lib/validate.js';

export const router = Router();

const COLS = 'id, name, description, deliver_to, rule, archived, created_by, created_at, updated_by, updated_at';

async function getSegment(q: any, id: string): Promise<any> {
  const { rows } = await q.query(`SELECT ${COLS} FROM mail_segments WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Segment');
  return rows[0];
}

/** The ids in a rule exist. 422 and not 404: the path is fine, the body names something missing. */
async function checkRuleIds(q: any, rule: Rule): Promise<void> {
  const one = async (table: string, id: string | undefined, code: string, field: string) => {
    if (id && !(await q.query(`SELECT id FROM ${table} WHERE id = $1`, [id])).rows[0]) throw unprocessable(code, `${field} does not exist`);
  };
  await one('teams', rule.team_id, 'UNKNOWN_TEAM', 'team_id');
  await one('seasons', rule.season_id, 'UNKNOWN_SEASON', 'season_id');
  await one('mail_groups', rule.group_id, 'UNKNOWN_GROUP', 'group_id');
}

async function assertNameFree(q: any, name: string, exceptId?: string): Promise<void> {
  const { rows } = await q.query('SELECT id FROM mail_segments WHERE name = $1', [name]);
  if (rows[0] && rows[0].id !== exceptId) throw conflict('SEGMENT_NAME_TAKEN', 'A segment with that name exists');
}

router.get('/segments', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const arch = typeof req.query.archived === 'string' ? oneOf(req.query.archived, 'archived', ['true', 'false', 'all'] as const) : 'false';
  const where = arch === 'all' ? '' : `WHERE archived = ${arch === 'true' ? 'true' : 'false'}`;
  const { rows } = await getStore().query(`SELECT ${COLS} FROM mail_segments ${where} ORDER BY name, id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.get('/segments/:id', staff(), h(async (req, res) => {
  res.json({ data: await getSegment(getStore(), uuid(req.params.id, 'id')) });
}));

// POST /segments { name, description?, deliver_to?, rule }
router.post('/segments', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'description', 'deliver_to', 'rule']);
  const name = text(b.name, 'name', { required: true, max: 80 })!;
  const description = text(b.description, 'description', { max: 300 }) ?? null;
  const deliverTo = oneOf(b.deliver_to, 'deliver_to', DELIVER_TO) ?? 'contacts';
  const rule = parseRule(b.rule, { allowAsOf: false });
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    await assertNameFree(q, name);
    await checkRuleIds(q, rule);
    const { rows } = await q.query(
      `INSERT INTO mail_segments (name, description, deliver_to, rule, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $5) RETURNING ${COLS}`,
      [name, description, deliverTo, JSON.stringify(rule), actor]
    );
    return rows[0];
  });
  res.status(201).json({ data: row });
}));

// PATCH /segments/:id { name?, description?, deliver_to?, rule?, archived? }  (a new rule replaces the old one)
router.patch('/segments/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'description', 'deliver_to', 'rule', 'archived']);
  const next: Record<string, unknown> = {};
  if (b.name !== undefined) next.name = text(b.name, 'name', { required: true, max: 80 });
  if (b.description !== undefined) next.description = text(b.description, 'description', { max: 300 }) ?? null;
  if (b.deliver_to !== undefined) next.deliver_to = oneOf(b.deliver_to, 'deliver_to', DELIVER_TO, { required: true });
  if (b.rule !== undefined) next.rule = parseRule(b.rule, { allowAsOf: false });
  if (b.archived !== undefined) next.archived = bool(b.archived, 'archived');
  if (!Object.keys(next).length) throw badRequest('Send at least one field');
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getSegment(q, id);
    if (next.name !== undefined) await assertNameFree(q, next.name as string, id);
    if (next.rule) await checkRuleIds(q, next.rule as Rule);
    const m = { ...cur, ...next };
    const { rows } = await q.query(
      `UPDATE mail_segments SET name = $2, description = $3, deliver_to = $4, rule = $5, archived = $6, updated_by = $7, updated_at = NOW() WHERE id = $1 RETURNING ${COLS}`,
      [id, m.name, m.description, m.deliver_to, JSON.stringify(m.rule), m.archived, actor]
    );
    return rows[0];
  });
  res.json({ data: row });
}));
