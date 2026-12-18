// Shared SQL for seasons, teams and roster rows (data model v3, 3.6 to 3.8). Routes call these inside a transaction.
// History is kept in dated rows: a row is closed with ended_on, never deleted or re-opened.
import { writeAudit } from './audit.js';
import type { Queryable } from './db.js';
import { conflict, notFound, unprocessable } from './errors.js';
import { assertLinkable } from './people.js';

export const SEASON_COLS = `id, name, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
  year, term, retired_at, created_by, created_at, updated_by, updated_at`;
export const TEAM_COLS = `id, season_id, name, age_group, carried_from_team_id, status, created_by, created_at, updated_at`;
export const ROSTER_COLS = `id, season_id, team_id, person_id, role, to_char(started_on, 'YYYY-MM-DD') AS started_on,
  to_char(ended_on, 'YYYY-MM-DD') AS ended_on, set_by, set_at, ended_by, ended_at, note`;

export const ROLES = ['player', 'coach', 'assistant_coach', 'manager', 'other'] as const;
export type Role = (typeof ROLES)[number];

/** YYYY-MM-DD plus n days. Calendar arithmetic in UTC, so no daylight-saving surprises. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function getSeason(q: Queryable, id: string, name = 'Season'): Promise<any> {
  const { rows } = await q.query(`SELECT ${SEASON_COLS} FROM seasons WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound(name);
  return rows[0];
}

export async function getTeam(q: Queryable, id: string, name = 'Team'): Promise<any> {
  const { rows } = await q.query(`SELECT ${TEAM_COLS} FROM teams WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound(name);
  return rows[0];
}

/** A team of a body id: 422 and not 404, because the path is fine and the body names something missing. */
export const teamOfBody = (q: Queryable, id: string, field: string) =>
  getTeam(q, id).catch((e) => { throw e.status === 404 ? unprocessable('UNKNOWN_TEAM', `${field} does not exist`) : e; });

/**
 * "This season" for a date (data model v3, 3.6): every season that contains the day. When none does (off-season),
 * the season that ended most recently, and off_season is true. Seasons may overlap, so there can be several.
 */
export async function seasonsOn(q: Queryable, day: string): Promise<{ seasons: any[]; off_season: boolean }> {
  const { rows } = await q.query(`SELECT ${SEASON_COLS} FROM seasons WHERE retired_at IS NULL AND starts_on <= $1 AND ends_on >= $1 ORDER BY starts_on DESC, name`, [day]);
  if (rows.length) return { seasons: rows, off_season: false };
  const { rows: past } = await q.query(`SELECT ${SEASON_COLS} FROM seasons WHERE retired_at IS NULL AND name <> 'Unknown' AND ends_on < $1 ORDER BY ends_on DESC, name LIMIT 1`, [day]);
  return { seasons: past, off_season: true };
}

/**
 * Adds a roster row after the checks, and writes the audit row. `person` must already be loaded with touchPerson
 * in this transaction (so a race on the open-row rule fails and re-checks). With dry = true nothing is written.
 *  - the person is usable (not merged or deceased), and is_player when the role is player
 *  - the team is active
 *  - no row for the same team, person and role overlaps [started_on, ended_on]: 409 ROSTER_ALREADY_OPEN when the
 *    overlapping row is still open, else ROSTER_OVERLAP
 */
export async function addMembership(
  q: Queryable,
  actor: string,
  m: { team: any; person: any; role: Role; started_on: string; ended_on?: string | null; note?: string | null },
  dry = false
): Promise<any> {
  const { team, person, role } = m;
  const endedOn = m.ended_on ?? null;
  assertLinkable(person, 'person');
  if (role === 'player' && !person.is_player) throw unprocessable('NOT_A_PLAYER', 'The person is not marked as a player');
  if (team.status !== 'active') throw unprocessable('TEAM_ARCHIVED', 'The team is archived');
  const { rows: clash } = await q.query(
    `SELECT id, to_char(ended_on, 'YYYY-MM-DD') AS ended_on FROM roster_memberships
     WHERE team_id = $1 AND person_id = $2 AND role = $3 AND ($5::date IS NULL OR started_on <= $5::date) AND (ended_on IS NULL OR ended_on >= $4::date)
     ORDER BY ended_on IS NULL DESC LIMIT 1`,
    [team.id, person.id, role, m.started_on, endedOn]
  );
  if (clash[0]) {
    throw conflict(clash[0].ended_on ? 'ROSTER_OVERLAP' : 'ROSTER_ALREADY_OPEN',
      clash[0].ended_on ? `The person already held that role on that team in an overlapping period (${clash[0].id})` : `The person is already on that team in that role (${clash[0].id})`);
  }
  if (dry) return null;
  const { rows } = await q.query(
    `INSERT INTO roster_memberships (season_id, team_id, person_id, role, started_on, ended_on, set_by, ended_by, ended_at, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${ROSTER_COLS}`,
    [team.season_id, team.id, person.id, role, m.started_on, endedOn, actor, endedOn ? actor : null, endedOn ? new Date() : null, m.note ?? null]
  );
  const row = rows[0];
  await writeAudit(q, {
    entity: 'roster', entity_id: row.id, person_id: person.id, action: 'create', actor,
    changes: { team_id: [null, team.id], role: [null, role], started_on: [null, m.started_on], ...(endedOn ? { ended_on: [null, endedOn] } : {}) },
  });
  return row;
}

/** Closes an open roster row. Returns null when it was already closed (another request got there first). */
export async function endMembership(q: Queryable, actor: string, id: string, day: string): Promise<any | null> {
  const { rows } = await q.query(
    `UPDATE roster_memberships SET ended_on = $2, ended_by = $3, ended_at = NOW() WHERE id = $1 AND ended_on IS NULL RETURNING ${ROSTER_COLS}`,
    [id, day, actor]
  );
  if (!rows[0]) return null;
  await writeAudit(q, { entity: 'roster', entity_id: id, person_id: rows[0].person_id, action: 'end', actor, changes: { ended_on: [null, day] } });
  return rows[0];
}
