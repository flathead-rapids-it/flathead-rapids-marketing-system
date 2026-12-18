// Teams: one row per team per season (data model v3, 3.7), and "copy roster from last season".
// A team is never reused across seasons: a new season gets new team rows, optionally linked to the old team.
import { Router } from 'express';
import { actorOf, staff } from '../../lib/auth.js';
import { diff, writeAudit } from '../../lib/audit.js';
import { getStore } from '../../lib/db.js';
import { badRequest, conflict, HttpError, unprocessable } from '../../lib/errors.js';
import { h, paging } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { touchPerson } from '../../lib/people.js';
import { addMembership, getSeason, getTeam, ROLES, teamOfBody, TEAM_COLS, type Role } from '../../lib/roster.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, bool, date, oneOf, onlyKeys, text } from '../../lib/validate.js';

export const router = Router();

const STATUSES = ['active', 'archived'] as const;
const MAX_COPY = 500; // one transaction, well under DSQL's 3,000 rows

router.get('/teams', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const where: string[] = [];
  const params: unknown[] = [];
  if (typeof req.query.season_id === 'string') { params.push(uuid(req.query.season_id, 'season_id')); where.push(`season_id = $${params.length}`); }
  if (typeof req.query.status === 'string') { params.push(oneOf(req.query.status, 'status', STATUSES)); where.push(`status = $${params.length}`); }
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `SELECT ${TEAM_COLS} FROM teams ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json({ data: rows, limit, offset });
}));

router.get('/teams/:id', staff(), h(async (req, res) => {
  res.json({ data: await getTeam(getStore(), uuid(req.params.id, 'id')) });
}));

/** carried_from_team_id: the team exists and is in another season. */
async function checkCarried(q: any, teamSeasonId: string, carriedId: string, selfId?: string): Promise<void> {
  if (carriedId === selfId) throw badRequest('A team cannot continue itself', 'SAME_TEAM');
  const from = await teamOfBody(q, carriedId, 'carried_from_team_id');
  if (from.season_id === teamSeasonId) throw unprocessable('SAME_SEASON', 'carried_from_team_id must be a team of another season');
}

async function assertNameFree(q: any, seasonId: string, name: string, exceptId?: string): Promise<void> {
  const { rows } = await q.query(`SELECT id FROM teams WHERE season_id = $1 AND name = $2`, [seasonId, name]);
  if (rows[0] && rows[0].id !== exceptId) throw conflict('TEAM_NAME_TAKEN', 'That season already has a team with that name');
}

// POST /teams { season_id, name, age_group?, carried_from_team_id? }
router.post('/teams', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['season_id', 'name', 'age_group', 'carried_from_team_id']);
  const seasonId = uuid(b.season_id, 'season_id');
  const name = text(b.name, 'name', { required: true, max: 80 })!;
  const age = text(b.age_group, 'age_group', { max: 40 }) ?? null;
  const carried = b.carried_from_team_id == null ? null : uuid(b.carried_from_team_id, 'carried_from_team_id');
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    await getSeason(q, seasonId).catch((e) => { throw e.status === 404 ? unprocessable('UNKNOWN_SEASON', 'season_id does not exist') : e; });
    await assertNameFree(q, seasonId, name);
    if (carried) await checkCarried(q, seasonId, carried);
    const { rows } = await q.query(
      `INSERT INTO teams (season_id, name, age_group, carried_from_team_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING ${TEAM_COLS}`,
      [seasonId, name, age, carried, actor]
    );
    await writeAudit(q, {
      entity: 'team', entity_id: rows[0].id, person_id: null, action: 'create', actor,
      changes: { season_id: [null, seasonId], name: [null, name], age_group: [null, age], carried_from_team_id: [null, carried] },
    });
    return rows[0];
  });
  res.status(201).json({ data: row });
}));

// PATCH /teams/:id { name?, age_group?, status?, carried_from_team_id? }. The season never changes.
// Archiving keeps the roster rows as they are: they are history.
router.patch('/teams/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'age_group', 'status', 'carried_from_team_id']);
  const next: Record<string, unknown> = {};
  if (b.name !== undefined) next.name = text(b.name, 'name', { required: true, max: 80 });
  if (b.age_group !== undefined) next.age_group = text(b.age_group, 'age_group', { max: 40 }) ?? null;
  if (b.status !== undefined) next.status = oneOf(b.status, 'status', STATUSES, { required: true });
  if (b.carried_from_team_id !== undefined) next.carried_from_team_id = b.carried_from_team_id === null ? null : uuid(b.carried_from_team_id, 'carried_from_team_id');
  if (!Object.keys(next).length) throw badRequest('Send at least one field');
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getTeam(q, id);
    if (next.name !== undefined) await assertNameFree(q, cur.season_id, next.name as string, id);
    if (next.carried_from_team_id) await checkCarried(q, cur.season_id, next.carried_from_team_id as string, id);
    const merged = { ...cur, ...next };
    const { rows } = await q.query(
      `UPDATE teams SET name = $2, age_group = $3, status = $4, carried_from_team_id = $5, updated_at = NOW() WHERE id = $1 RETURNING ${TEAM_COLS}`,
      [id, merged.name, merged.age_group, merged.status, merged.carried_from_team_id]
    );
    const changes = diff(cur, next);
    if (Object.keys(changes).length) {
      const archived = next.status === 'archived' && cur.status !== 'archived';
      const unarchived = next.status === 'active' && cur.status === 'archived';
      await writeAudit(q, { entity: 'team', entity_id: id, person_id: null, action: archived ? 'archive' : unarchived ? 'reopen' : 'update', actor, changes });
    }
    return rows[0];
  });
  res.json({ data: row });
}));

// POST /teams/:id/copy-roster { from_team_id, as_of?, started_on?, roles?, person_ids?, dry_run? }
// Copies who was on the OLD team on as_of (default: the last day of the old team's season) onto this team as NEW
// roster rows starting on started_on (default: the first day of this team's season). The old rows are not touched.
// People who cannot be copied (merged, deceased, already on this team in that role, not a player) are listed in
// "skipped" with a reason and do not stop the others. dry_run shows the result and writes nothing.
router.post('/teams/:id/copy-roster', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['from_team_id', 'as_of', 'started_on', 'roles', 'person_ids', 'dry_run']);
  const fromId = uuid(b.from_team_id, 'from_team_id');
  if (fromId === id) throw badRequest('Copy from another team', 'SAME_TEAM');
  const asOfIn = date(b.as_of, 'as_of');
  const startedIn = date(b.started_on, 'started_on');
  const dry = bool(b.dry_run, 'dry_run') ?? false;
  let roles: Role[] | null = null;
  if (b.roles !== undefined) {
    if (!Array.isArray(b.roles) || !b.roles.length) throw badRequest('roles must be a short list');
    roles = b.roles.map((r) => oneOf(r, 'roles', ROLES, { required: true })!);
  }
  let only: Set<string> | null = null;
  if (b.person_ids !== undefined) {
    if (!Array.isArray(b.person_ids) || b.person_ids.length > MAX_COPY) throw badRequest(`person_ids must be a list of up to ${MAX_COPY} ids`);
    only = new Set(b.person_ids.map((x) => uuid(x, 'person_ids')));
  }
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    const target = await getTeam(q, id);
    const source = await teamOfBody(q, fromId, 'from_team_id');
    if (target.status !== 'active') throw unprocessable('TEAM_ARCHIVED', 'The team is archived');
    const sourceSeason = await getSeason(q, source.season_id);
    const targetSeason = await getSeason(q, target.season_id);
    const asOf = asOfIn ?? sourceSeason.ends_on;
    const startedOn = startedIn ?? targetSeason.starts_on;

    const { rows: src } = await q.query(
      `SELECT person_id, role, note FROM roster_memberships WHERE team_id = $1 AND started_on <= $2::date AND (ended_on IS NULL OR ended_on >= $2::date)
       ORDER BY person_id, role LIMIT ${MAX_COPY + 1}`,
      [source.id, asOf]
    );
    if (src.length > MAX_COPY) throw badRequest(`That team has more than ${MAX_COPY} roster rows on ${asOf}. Copy in parts with person_ids.`, 'TOO_MANY');
    const copied: any[] = [];
    const skipped: { person_id: string; role: string; reason: string }[] = [];
    for (const s of src) {
      if ((roles && !roles.includes(s.role)) || (only && !only.has(s.person_id))) continue;
      const person = await touchPerson(q, s.person_id, actor);
      try {
        const row = await addMembership(q, actor, { team: target, person, role: s.role, started_on: startedOn, note: s.note }, dry);
        copied.push(row ?? { person_id: s.person_id, role: s.role, started_on: startedOn });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        skipped.push({ person_id: s.person_id, role: s.role, reason: e.code });
      }
    }
    return { copied, skipped, as_of: asOf, started_on: startedOn };
  });
  res.status(dry ? 200 : 201).json({ data: out.copied, skipped: out.skipped, as_of: out.as_of, started_on: out.started_on, dry_run: dry });
}));
