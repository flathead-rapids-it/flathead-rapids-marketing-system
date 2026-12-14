// Relationships: who an adult (or other person) is to a player, with dates and who set it (data model v3, 3.4).
// A row is never deleted or re-opened: ending closes it, a new link is a new row, so history stays honest.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { writeAudit } from '../lib/audit.js';
import { today } from '../lib/clock.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { assertLinkable, createRecipient, endRelationship, getPerson, REL_COLS, touchPerson } from '../lib/people.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, date, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

export const RELATIONS = ['parent', 'step_parent', 'guardian', 'grandparent', 'sibling', 'other'] as const;
export const END_REASONS = ['changed', 'no_longer_involved', 'requested', 'data_fix', 'deceased', 'other'] as const;
const SOURCES = ['manual', 'csv', 'consent_match'] as const;

router.get('/relationships', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const where: string[] = [];
  const params: unknown[] = [];
  for (const k of ['player_id', 'contact_id'] as const) {
    if (typeof req.query[k] === 'string') {
      params.push(uuid(req.query[k], k));
      where.push(`${k} = $${params.length}`);
    }
  }
  if (req.query.open === 'true') where.push('ended_on IS NULL');
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `SELECT ${REL_COLS} FROM person_relationships ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY started_on DESC, set_at DESC, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json({ data: rows, limit, offset });
}));

router.get('/relationships/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${REL_COLS} FROM person_relationships WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Relationship');
  res.json({ data: rows[0] });
}));

// POST /relationships { player_id, contact_id, relation, relation_note?, started_on?, source?, recipient_address_ids? }
// Creating a relationship also creates a recipient link for each current address of the contact. recipient_address_ids
// (person_contact_point ids) picks fewer, [] picks none.
router.post('/relationships', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['player_id', 'contact_id', 'relation', 'relation_note', 'started_on', 'source', 'recipient_address_ids']);
  const playerId = uuid(b.player_id, 'player_id');
  const contactId = uuid(b.contact_id, 'contact_id');
  if (playerId === contactId) throw badRequest('A person cannot be linked to themselves', 'SAME_PERSON');
  const relation = oneOf(b.relation, 'relation', RELATIONS, { required: true })!;
  const note = text(b.relation_note, 'relation_note', { max: 200 }) ?? null;
  const startedOn = date(b.started_on, 'started_on') ?? today();
  const source = oneOf(b.source, 'source', SOURCES) ?? 'manual';
  let only: string[] | null = null;
  if (b.recipient_address_ids !== undefined) {
    if (!Array.isArray(b.recipient_address_ids) || b.recipient_address_ids.length > 100) throw badRequest('recipient_address_ids must be a short list');
    only = b.recipient_address_ids.map((x) => uuid(x, 'recipient_address_ids'));
  }
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    // Both ids are checked. The player row is written (see touchPerson) so a race on the open-row rule fails and re-checks.
    const player = await touchPerson(q, playerId, actor, 'Player').catch((e) => { throw e.status === 404 ? unprocessable('UNKNOWN_PLAYER', 'player_id does not exist') : e; });
    const contact = await getPerson(q, contactId, 'Contact').catch((e) => { throw e.status === 404 ? unprocessable('UNKNOWN_CONTACT', 'contact_id does not exist') : e; });
    if (!player.is_player) throw unprocessable('NOT_A_PLAYER', 'player_id is not marked as a player');
    assertLinkable(player, 'player');
    assertLinkable(contact, 'contact');

    const { rows: open } = await q.query(
      `SELECT id FROM person_relationships WHERE player_id = $1 AND contact_id = $2 AND relation = $3 AND ended_on IS NULL`,
      [playerId, contactId, relation]
    );
    if (open[0]) throw conflict('RELATIONSHIP_ALREADY_OPEN', `That ${relation} link is already open (${open[0].id})`);
    const { rows: same } = await q.query(
      `SELECT id FROM person_relationships WHERE player_id = $1 AND contact_id = $2 AND relation = $3 AND started_on = $4`,
      [playerId, contactId, relation, startedOn]
    );
    if (same[0]) throw conflict('RELATIONSHIP_SAME_DAY', 'A link of this kind already started on that day. Use a later start date.');

    const { rows } = await q.query(
      `INSERT INTO person_relationships (player_id, contact_id, relation, relation_note, started_on, set_by, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${REL_COLS}`,
      [playerId, contactId, relation, note, startedOn, actor, source]
    );
    const rel = rows[0];
    await writeAudit(q, {
      entity: 'relationship', entity_id: rel.id, person_id: playerId, action: 'create', actor,
      changes: { contact_id: [null, contactId], relation: [null, relation], started_on: [null, startedOn] },
    });

    const { rows: addrs } = await q.query(`SELECT p.id FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL AND c.channel = 'email' ORDER BY p.is_primary DESC, p.priority, p.added_at, p.id`, [contactId]);
    const mine = new Set(addrs.map((a) => a.id));
    if (only) for (const id of only) if (!mine.has(id)) throw unprocessable('ADDRESS_NOT_CONTACTS', `Address ${id} is not a current address of the contact`);
    const chosen = only ?? [...mine];
    const recipients: any[] = [];
    for (const pcpId of chosen) {
      recipients.push(await createRecipient(q, actor, { player_id: playerId, person_contact_point_id: pcpId, relationship_id: rel.id, started_on: startedOn }, true));
    }
    return { rel, recipients };
  });
  res.status(201).json({ data: out.rel, recipients: out.recipients });
}));

// POST /relationships/:id/end { end_reason, ended_on? }
router.post('/relationships/:id/end', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['end_reason', 'ended_on']);
  const reason = oneOf(b.end_reason, 'end_reason', END_REASONS, { required: true })!;
  const day = date(b.ended_on, 'ended_on') ?? today();
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query(`SELECT ${REL_COLS} FROM person_relationships WHERE id = $1`, [id]);
    const cur = rows[0];
    if (!cur) throw notFound('Relationship');
    if (cur.ended_on) throw conflict('RELATIONSHIP_ENDED', 'That relationship has already ended');
    if (day < cur.started_on) throw badRequest(`ended_on cannot be before started_on (${cur.started_on})`);
    const done = await endRelationship(q, actor, id, day, reason);
    if (!done) throw conflict('RELATIONSHIP_ENDED', 'That relationship has already ended');
    return done;
  });
  res.json({ data: out.rel, ended_recipients: out.recipients });
}));
