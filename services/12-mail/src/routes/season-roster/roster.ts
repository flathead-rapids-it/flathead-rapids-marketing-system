// Roster: who was on which team, when, as what (data model v3, 3.8 and 8). Rows are closed with ended_on, never
// deleted. A mid-season move closes the old row the day before and opens a new row.
import { Router } from 'express';
import { actorOf, staff } from '../../lib/auth.js';
import { writeAudit } from '../../lib/audit.js';
import { today } from '../../lib/clock.js';
import { getStore } from '../../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js';
import { h, paging } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { getPerson, touchPerson } from '../../lib/people.js';
import { addDays, addMembership, endMembership, getTeam, ROLES, ROSTER_COLS, teamOfBody } from '../../lib/roster.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, date, oneOf, onlyKeys, text } from '../../lib/validate.js';

export const router = Router();

// Roster rows with the team, season and person they belong to, for lists and history.
const JOINED = `SELECT rm.id, rm.season_id, rm.team_id, rm.person_id, rm.role, to_char(rm.started_on, 'YYYY-MM-DD') AS started_on,
  to_char(rm.ended_on, 'YYYY-MM-DD') AS ended_on, rm.set_by, rm.set_at, rm.ended_by, rm.ended_at, rm.note,
  t.name AS team_name, t.age_group, s.name AS season_name, p.first_name, p.last_name, p.status AS person_status
  FROM roster_memberships rm JOIN teams t ON t.id = rm.team_id JOIN seasons s ON s.id = rm.season_id JOIN people p ON p.id = rm.person_id`;

/**
 * Reads roster rows. Filters: team_id, season_id, person_id, role, on (the rows that were current on that day),
 * open=true (not ended). Oldest start first, so a person's list reads as a history.
 */
async function list(filters: { team_id?: string; season_id?: string; person_id?: string; role?: string; on?: string; open?: boolean }, limit: number, offset: number) {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (filters.team_id) add('rm.team_id = ?', filters.team_id);
  if (filters.season_id) add('rm.season_id = ?', filters.season_id);
  if (filters.person_id) add('rm.person_id = ?', filters.person_id);
  if (filters.role) add('rm.role = ?', filters.role);
  if (filters.on) { add('rm.started_on <= ?::date', filters.on); add('(rm.ended_on IS NULL OR rm.ended_on >= ?::date)', filters.on); }
  if (filters.open) where.push('rm.ended_on IS NULL');
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `${JOINED} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY rm.started_on, t.name, p.last_name, p.first_name, rm.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

function filtersOf(req: any, extra: Record<string, unknown> = {}): { team_id?: string; season_id?: string; person_id?: string; role?: string; on?: string; open?: boolean } {
  const q = req.query;
  return {
    team_id: typeof q.team_id === 'string' ? uuid(q.team_id, 'team_id') : undefined,
    season_id: typeof q.season_id === 'string' ? uuid(q.season_id, 'season_id') : undefined,
    person_id: typeof q.person_id === 'string' ? uuid(q.person_id, 'person_id') : undefined,
    role: typeof q.role === 'string' ? oneOf(q.role, 'role', ROLES) : undefined,
    on: typeof q.on === 'string' ? date(q.on, 'on') : undefined,
    open: q.open === 'true',
    ...extra,
  } as any;
}

// GET /roster?team_id&season_id&person_id&role&on&open  (everyone in season S: season_id only)
router.get('/roster', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 200, 1000);
  res.json({ data: await list(filtersOf(req), limit, offset), limit, offset });
}));

// GET /teams/:id/roster?on=D  who was on the team on D (default today). all=true: every row the team ever had.
router.get('/teams/:id/roster', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await getTeam(getStore(), id);
  const { limit, offset } = paging(req, 500, 1000);
  const f = filtersOf(req, { team_id: id, season_id: undefined, person_id: undefined, open: false });
  if (req.query.all !== 'true') f.on = f.on ?? today();
  else f.on = undefined;
  res.json({ data: await list(f, limit, offset), limit, offset, on: f.on ?? null });
}));

// GET /people/:id/roster  every team the person was ever on, oldest first, with season and team names.
router.get('/people/:id/roster', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await getPerson(getStore(), id);
  const { limit, offset } = paging(req, 200, 1000);
  res.json({ data: await list(filtersOf(req, { person_id: id, team_id: undefined, season_id: undefined }), limit, offset), limit, offset });
}));

// POST /teams/:id/roster { person_id, role, started_on?, ended_on?, note? }
// ended_on is for entering past history; leave it out for someone who is on the team now.
router.post('/teams/:id/roster', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['person_id', 'role', 'started_on', 'ended_on', 'note']);
  const personId = uuid(b.person_id, 'person_id');
  const role = oneOf(b.role, 'role', ROLES, { required: true })!;
  const started = date(b.started_on, 'started_on') ?? today();
  const ended = date(b.ended_on, 'ended_on') ?? null;
  if (ended && ended < started) throw badRequest('ended_on cannot be before started_on', 'BAD_DATES');
  const note = text(b.note, 'note', { max: 100 }) ?? null;
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const team = await getTeam(q, id);
    const person = await touchPerson(q, personId, actor, 'Person').catch((e) => { throw e.status === 404 ? unprocessable('UNKNOWN_PERSON', 'person_id does not exist') : e; });
    return addMembership(q, actor, { team, person, role, started_on: started, ended_on: ended, note });
  });
  res.status(201).json({ data: row });
}));

async function getRow(q: any, id: string): Promise<any> {
  const { rows } = await q.query(`SELECT ${ROSTER_COLS} FROM roster_memberships WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Roster row');
  return rows[0];
}

router.get('/roster/:id', staff(), h(async (req, res) => {
  res.json({ data: await getRow(getStore(), uuid(req.params.id, 'id')) });
}));

// PATCH /roster/:id { note } . Dates change only by end or move, so the history stays honest.
router.patch('/roster/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['note']);
  if (b.note === undefined) throw badRequest('Send a note');
  const note = text(b.note, 'note', { max: 100 }) ?? null;
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getRow(q, id);
    const { rows } = await q.query(`UPDATE roster_memberships SET note = $2 WHERE id = $1 RETURNING ${ROSTER_COLS}`, [id, note]);
    if ((cur.note ?? null) !== note) {
      await writeAudit(q, { entity: 'roster', entity_id: id, person_id: cur.person_id, action: 'update', actor, changes: { note: [cur.note ?? null, note] } });
    }
    return rows[0];
  });
  res.json({ data: row });
}));

// POST /roster/:id/end { ended_on? }  last day on the team (default today).
router.post('/roster/:id/end', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['ended_on']);
  const day = date(b.ended_on, 'ended_on') ?? today();
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getRow(q, id);
    await touchPerson(q, cur.person_id, actor);
    if (cur.ended_on) throw conflict('ROSTER_ENDED', 'That roster row has already ended');
    if (day < cur.started_on) throw badRequest(`ended_on cannot be before started_on (${cur.started_on})`, 'BAD_DATES');
    const done = await endMembership(q, actor, id, day);
    if (!done) throw conflict('ROSTER_ENDED', 'That roster row has already ended');
    return done;
  });
  res.json({ data: row });
}));

// POST /roster/:id/move { to_team_id, moved_on?, note? }  a mid-season switch. moved_on is the first day on the new
// team (default today). The old row ends the day before and a new row with the same role starts on moved_on, in
// one transaction, so the person is never on neither team and never on both.
router.post('/roster/:id/move', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['to_team_id', 'moved_on', 'note']);
  const toId = uuid(b.to_team_id, 'to_team_id');
  const movedOn = date(b.moved_on, 'moved_on') ?? today();
  const note = text(b.note, 'note', { max: 100 });
  const actor = actorOf(req);
  const out = await inTransaction(getStore(), async (q) => {
    const cur = await getRow(q, id);
    const person = await touchPerson(q, cur.person_id, actor);
    const to = await teamOfBody(q, toId, 'to_team_id');
    if (cur.ended_on) throw conflict('ROSTER_ENDED', 'That roster row has already ended');
    if (to.id === cur.team_id) throw badRequest('Pick another team', 'SAME_TEAM');
    const lastDay = addDays(movedOn, -1);
    if (lastDay < cur.started_on) throw badRequest(`moved_on must be after the day the row started (${cur.started_on})`, 'MOVE_TOO_EARLY');
    const ended = await endMembership(q, actor, id, lastDay);
    if (!ended) throw conflict('ROSTER_ENDED', 'That roster row has already ended');
    const created = await addMembership(q, actor, { team: to, person, role: cur.role, started_on: movedOn, note: note ?? cur.note });
    return { ended, created };
  });
  res.status(201).json({ data: out.created, ended: out.ended });
}));
