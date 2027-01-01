// Static groups: a hand-made list of people (subjects). deliver_to says whose address the mail goes to (data model v3, 5.1).
// A group is archived, never deleted. A member can be taken out.
import { Router } from 'express';
import { actorOf, staff } from '../../lib/auth.js';
import { DELIVER_TO } from '../../lib/audience.js';
import { getStore } from '../../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js';
import { h, paging } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, bool, oneOf, onlyKeys, text } from '../../lib/validate.js';

export const router = Router();

const MAX_ADD = 200; // one request adds at most this many people (well under the DSQL 3,000 row limit)
const GROUP_COLS = 'id, name, description, deliver_to, archived, created_by, created_at, updated_by, updated_at';

async function getGroup(q: any, id: string): Promise<any> {
  const { rows } = await q.query(`SELECT ${GROUP_COLS} FROM mail_groups WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Group');
  return rows[0];
}

async function memberCount(q: any, id: string): Promise<number> {
  return Number((await q.query('SELECT COUNT(*)::int AS n FROM mail_group_members WHERE group_id = $1', [id])).rows[0].n);
}

async function assertNameFree(q: any, name: string, exceptId?: string): Promise<void> {
  const { rows } = await q.query('SELECT id FROM mail_groups WHERE name = $1', [name]);
  if (rows[0] && rows[0].id !== exceptId) throw conflict('GROUP_NAME_TAKEN', 'A group with that name exists');
}

/** Adds people to a group inside a transaction. Unknown ids are refused as a whole (422), people already in it are skipped. */
async function addMembers(q: any, groupId: string, ids: string[], actor: string): Promise<{ added: number; already: number }> {
  const unique = [...new Set(ids)];
  const { rows: found } = await q.query('SELECT id FROM people WHERE id = ANY($1::uuid[])', [unique]);
  if (found.length !== unique.length) {
    const have = new Set(found.map((r: any) => r.id));
    throw unprocessable('UNKNOWN_PERSON', `Unknown person: ${unique.filter((i) => !have.has(i)).slice(0, 5).join(', ')}`);
  }
  const { rows: existing } = await q.query('SELECT person_id FROM mail_group_members WHERE group_id = $1 AND person_id = ANY($2::uuid[])', [groupId, unique]);
  const has = new Set(existing.map((r: any) => r.person_id));
  let added = 0;
  for (const id of unique) {
    if (has.has(id)) continue;
    await q.query('INSERT INTO mail_group_members (group_id, person_id, added_by) VALUES ($1, $2, $3)', [groupId, id, actor]);
    added++;
  }
  return { added, already: unique.length - added };
}

function personIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_ADD) throw badRequest(`person_ids must be a list of 1 to ${MAX_ADD} ids`);
  return v.map((x) => uuid(x, 'person_ids'));
}

router.get('/groups', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const arch = typeof req.query.archived === 'string' ? oneOf(req.query.archived, 'archived', ['true', 'false', 'all'] as const) : 'false';
  const where = arch === 'all' ? '' : `WHERE archived = ${arch === 'true' ? 'true' : 'false'}`;
  const { rows } = await getStore().query(
    `SELECT ${GROUP_COLS} FROM mail_groups ${where} ORDER BY name, id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

// POST /groups { name, description?, deliver_to?, person_ids? }
router.post('/groups', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'description', 'deliver_to', 'person_ids']);
  const name = text(b.name, 'name', { required: true, max: 80 })!;
  const description = text(b.description, 'description', { max: 300 }) ?? null;
  const deliverTo = oneOf(b.deliver_to, 'deliver_to', DELIVER_TO) ?? 'contacts';
  const ids = b.person_ids === undefined ? [] : personIds(b.person_ids);
  const actor = actorOf(req);
  const out = await inTransaction(getStore(), async (q) => {
    await assertNameFree(q, name);
    const { rows } = await q.query(
      `INSERT INTO mail_groups (name, description, deliver_to, created_by, updated_by) VALUES ($1, $2, $3, $4, $4) RETURNING ${GROUP_COLS}`,
      [name, description, deliverTo, actor]
    );
    const members = ids.length ? await addMembers(q, rows[0].id, ids, actor) : { added: 0, already: 0 };
    return { group: rows[0], members };
  });
  res.status(201).json({ data: { ...out.group, member_count: out.members.added } });
}));

router.get('/groups/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const q = getStore();
  res.json({ data: { ...(await getGroup(q, id)), member_count: await memberCount(q, id) } });
}));

// PATCH /groups/:id { name?, description?, deliver_to?, archived? }
router.patch('/groups/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'description', 'deliver_to', 'archived']);
  const next: Record<string, unknown> = {};
  if (b.name !== undefined) next.name = text(b.name, 'name', { required: true, max: 80 });
  if (b.description !== undefined) next.description = text(b.description, 'description', { max: 300 }) ?? null;
  if (b.deliver_to !== undefined) next.deliver_to = oneOf(b.deliver_to, 'deliver_to', DELIVER_TO, { required: true });
  if (b.archived !== undefined) next.archived = bool(b.archived, 'archived');
  if (!Object.keys(next).length) throw badRequest('Send at least one field');
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getGroup(q, id);
    if (next.name !== undefined) await assertNameFree(q, next.name as string, id);
    const m = { ...cur, ...next };
    const { rows } = await q.query(
      `UPDATE mail_groups SET name = $2, description = $3, deliver_to = $4, archived = $5, updated_by = $6, updated_at = NOW() WHERE id = $1 RETURNING ${GROUP_COLS}`,
      [id, m.name, m.description, m.deliver_to, m.archived, actor]
    );
    return { ...rows[0], member_count: await memberCount(q, id) };
  });
  res.json({ data: row });
}));

const MAX_DELETE_MEMBERS = 2500; // one DSQL transaction holds at most 3,000 changed rows

// DELETE /groups/:id  Removes the group and its member rows. There are no foreign keys, so the service checks for itself:
// a send (any status, a sent one is history) or a segment rule that points at the group blocks the delete (409 GROUP_IN_USE). Archive it instead.
router.delete('/groups/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await inTransaction(getStore(), async (q) => {
    await getGroup(q, id);
    const sends = await q.query(
      `SELECT COUNT(*)::int AS n FROM mail_sends WHERE audience->'source'->>'group_id' = $1 OR audience->'rule'->>'group_id' = $1`, [id]);
    const segs = await q.query(`SELECT COUNT(*)::int AS n FROM mail_segments WHERE rule->>'group_id' = $1`, [id]);
    const s = Number(sends.rows[0].n), g = Number(segs.rows[0].n);
    if (s || g) {
      const used = [s ? `${s} send${s === 1 ? '' : 's'}` : '', g ? `${g} segment${g === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      throw conflict('GROUP_IN_USE', `This group is used by ${used}. Archive it instead of deleting it.`);
    }
    if ((await memberCount(q, id)) > MAX_DELETE_MEMBERS) throw conflict('GROUP_TOO_BIG', 'Remove most of the members first, then delete the group');
    await q.query('DELETE FROM mail_group_members WHERE group_id = $1', [id]);
    await q.query('DELETE FROM mail_groups WHERE id = $1', [id]);
  });
  res.json({ deleted: true });
}));

router.get('/groups/:id/members', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { limit, offset } = paging(req, 100, 500);
  const q = getStore();
  await getGroup(q, id);
  const { rows } = await q.query(
    `SELECT gm.person_id, gm.added_by, gm.added_at, p.first_name, p.last_name, p.status, p.is_player
     FROM mail_group_members gm JOIN people p ON p.id = gm.person_id
     WHERE gm.group_id = $1 ORDER BY p.last_name, p.first_name, p.id LIMIT $2 OFFSET $3`, [id, limit, offset]);
  res.json({ data: rows, limit, offset, total: await memberCount(q, id) });
}));

// POST /groups/:id/members { person_ids }  adds people. 422 UNKNOWN_PERSON when any id does not exist (nothing is added).
router.post('/groups/:id/members', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['person_ids']);
  const ids = personIds(b.person_ids);
  const actor = actorOf(req);
  const out = await inTransaction(getStore(), async (q) => {
    const g = await getGroup(q, id);
    if (g.archived) throw conflict('GROUP_ARCHIVED', 'The group is archived');
    // Write the group row, so two requests on one group touch the same row (DSQL conflict detection).
    await q.query('UPDATE mail_groups SET updated_by = $2, updated_at = NOW() WHERE id = $1', [id, actor]);
    return { ...(await addMembers(q, id, ids, actor)) };
  });
  res.status(201).json(out);
}));

router.delete('/groups/:id/members/:personId', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const personId = uuid(req.params.personId, 'personId');
  const actor = actorOf(req);
  await inTransaction(getStore(), async (q) => {
    await getGroup(q, id);
    const { rows } = await q.query('DELETE FROM mail_group_members WHERE group_id = $1 AND person_id = $2 RETURNING id', [id, personId]);
    if (!rows[0]) throw notFound('Member');
    await q.query('UPDATE mail_groups SET updated_by = $2, updated_at = NOW() WHERE id = $1', [id, actor]);
  });
  res.json({ removed: true });
}));
