// Shared SQL for people, addresses, relationships and recipient links. Routes call these inside a transaction.
import { writeAudit } from './audit.js';
import type { Queryable } from './db.js';
import { conflict, notFound, unprocessable } from './errors.js';

// DATE columns come back as text (YYYY-MM-DD), not as a JS Date in the server's time zone.
export const PERSON_COLS = `id, first_name, last_name, aka, birth_year, is_player, status, merged_into_id, channel_mode, consent_player_id, source, notes, gender,
  created_by, created_at, updated_by, updated_at`;
export const REL_COLS = `id, player_id, contact_id, relation, relation_note, to_char(started_on, 'YYYY-MM-DD') AS started_on,
  to_char(ended_on, 'YYYY-MM-DD') AS ended_on, end_reason, set_by, set_at, ended_by, ended_at, source`;
export const REC_COLS = `id, player_id, person_contact_point_id, relationship_id, to_char(started_on, 'YYYY-MM-DD') AS started_on,
  to_char(ended_on, 'YYYY-MM-DD') AS ended_on, set_by, set_at, ended_by, ended_at`;

/**
 * Loads a person AND writes the row (updated_at), so two transactions that change the same person's links
 * conflict (40001) and the loser re-checks the open-row rules on retry. Without the write, DSQL's snapshot
 * isolation would let both insert an "open" row. 404 when the person does not exist.
 */
export async function touchPerson(q: Queryable, id: string, actor: string, name = 'Person'): Promise<any> {
  const { rows } = await q.query(`UPDATE people SET updated_at = NOW(), updated_by = $2 WHERE id = $1 RETURNING ${PERSON_COLS}`, [id, actor]);
  if (!rows[0]) throw notFound(name);
  return rows[0];
}

export async function getPerson(q: Queryable, id: string, name = 'Person'): Promise<any> {
  const { rows } = await q.query(`SELECT ${PERSON_COLS} FROM people WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound(name);
  return rows[0];
}

/** A merged or deceased person cannot be newly linked to anyone. */
export function assertLinkable(p: any, role: string): void {
  if (p.status === 'merged' || p.status === 'deceased') throw unprocessable('PERSON_NOT_USABLE', `The ${role} is ${p.status} and cannot be linked`);
}

/**
 * Creates one player_recipients row (the address that gets mail about a player). Checks every id:
 *  - the player exists (and the row is written, see touchPerson)
 *  - the address link exists, belongs to the right person and is not removed
 *  - with a relationship: it is open, is for this player, and the address belongs to its contact
 *  - without one ("the player's own address"): the address belongs to the player
 *  - no other open row for the same player, address and relationship (the open-row rule)
 * `touched` skips the player write when the caller has already done it in this transaction.
 */
export async function createRecipient(
  q: Queryable,
  actor: string,
  r: { player_id: string; person_contact_point_id: string; relationship_id: string | null; started_on: string },
  touched = false
): Promise<any> {
  if (!touched) await touchPerson(q, r.player_id, actor, 'Player');
  const { rows: pcps } = await q.query(`SELECT p.id, p.person_id, p.removed_at, c.channel FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.id = $1`, [r.person_contact_point_id]);
  const pcp = pcps[0];
  if (!pcp) throw unprocessable('UNKNOWN_ADDRESS_LINK', 'person_contact_point_id does not exist');
  if (pcp.removed_at) throw unprocessable('ADDRESS_REMOVED', 'That address was removed from its person');
  if (pcp.channel !== 'email') throw unprocessable('CHANNEL_NOT_ENABLED', 'Only email addresses can get mail about a player');

  if (r.relationship_id) {
    const { rows } = await q.query(`SELECT id, player_id, contact_id, ended_on FROM person_relationships WHERE id = $1`, [r.relationship_id]);
    const rel = rows[0];
    if (!rel) throw unprocessable('UNKNOWN_RELATIONSHIP', 'relationship_id does not exist');
    if (rel.player_id !== r.player_id) throw unprocessable('RELATIONSHIP_OTHER_PLAYER', 'That relationship is for a different player');
    if (rel.ended_on) throw unprocessable('RELATIONSHIP_ENDED', 'That relationship has ended');
    if (pcp.person_id !== rel.contact_id) throw unprocessable('ADDRESS_NOT_CONTACTS', 'That address does not belong to the relationship\'s contact');
  } else if (pcp.person_id !== r.player_id) {
    throw unprocessable('NOT_PLAYERS_ADDRESS', "Without a relationship the address must be the player's own");
  }

  const { rows: open } = await q.query(
    `SELECT id FROM player_recipients WHERE player_id = $1 AND person_contact_point_id = $2 AND ended_on IS NULL AND relationship_id IS NOT DISTINCT FROM $3`,
    [r.player_id, r.person_contact_point_id, r.relationship_id]
  );
  if (open[0]) throw conflict('RECIPIENT_ALREADY_OPEN', 'That address already gets mail about this player');

  const { rows: dup } = await q.query(
    `SELECT id FROM player_recipients WHERE player_id = $1 AND person_contact_point_id = $2 AND started_on = $3 AND relationship_id IS NOT DISTINCT FROM $4`,
    [r.player_id, r.person_contact_point_id, r.started_on, r.relationship_id]
  );
  if (dup[0]) throw conflict('RECIPIENT_SAME_DAY', 'A link for this address and player already started on that day. Use a later start date.');

  const { rows } = await q.query(
    `INSERT INTO player_recipients (player_id, person_contact_point_id, relationship_id, started_on, set_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${REC_COLS}`,
    [r.player_id, r.person_contact_point_id, r.relationship_id, r.started_on, actor]
  );
  await writeAudit(q, {
    entity: 'player_recipient', entity_id: rows[0].id, person_id: r.player_id, action: 'create', actor,
    changes: { person_contact_point_id: [null, r.person_contact_point_id], relationship_id: [null, r.relationship_id], started_on: [null, r.started_on] },
  });
  return rows[0];
}

/** Closes open recipient rows matching `where` (a SQL condition on player_recipients with $1.. params) on `day`. */
export async function endRecipients(q: Queryable, actor: string, day: string, where: string, params: unknown[]): Promise<any[]> {
  const n = params.length;
  const { rows } = await q.query(
    `UPDATE player_recipients SET ended_on = GREATEST(started_on, $${n + 1}::date), ended_by = $${n + 2}, ended_at = NOW()
      WHERE ended_on IS NULL AND (${where}) RETURNING ${REC_COLS}`,
    [...params, day, actor]
  );
  for (const rec of rows) {
    await writeAudit(q, { entity: 'player_recipient', entity_id: rec.id, person_id: rec.player_id, action: 'end', actor, changes: { ended_on: [null, rec.ended_on] } });
  }
  return rows;
}

/** Closes one relationship and its recipient rows in the caller's transaction. Returns the closed row, or null when it was not open. */
export async function endRelationship(q: Queryable, actor: string, id: string, day: string, reason: string): Promise<{ rel: any; recipients: any[] } | null> {
  const { rows } = await q.query(
    `UPDATE person_relationships SET ended_on = $2::date, end_reason = $3, ended_by = $4, ended_at = NOW()
      WHERE id = $1 AND ended_on IS NULL RETURNING ${REL_COLS}`,
    [id, day, reason, actor]
  );
  if (!rows[0]) return null;
  await writeAudit(q, { entity: 'relationship', entity_id: id, person_id: rows[0].player_id, action: 'end', actor, changes: { ended_on: [null, day], end_reason: [null, reason] } });
  const recipients = await endRecipients(q, actor, day, 'relationship_id = $1', [id]);
  return { rel: rows[0], recipients };
}
