// Player recipients: which address gets mail about which player (data model v3, 3.5).
// A relationship says who the adult is. A recipient row says which of that adult's addresses is used.
// relationship_id null means the player's own address.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { today } from '../lib/clock.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { createRecipient, endRecipients, REC_COLS } from '../lib/people.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, date, onlyKeys } from '../lib/validate.js';

export const router = Router();

// GET /players/:id/recipients?open=true : each link with the address and who owns it.
router.get('/players/:id/recipients', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const store = getStore();
  const { rows: p } = await store.query('SELECT id FROM people WHERE id = $1', [id]);
  if (!p[0]) throw notFound('Player');
  const { rows } = await store.query(
    `SELECT r.id, r.player_id, r.person_contact_point_id, r.relationship_id, to_char(r.started_on, 'YYYY-MM-DD') AS started_on,
            to_char(r.ended_on, 'YYYY-MM-DD') AS ended_on, r.set_by, r.set_at, r.ended_by, r.ended_at,
            pcp.person_id AS owner_id, pcp.removed_at AS address_removed_at, c.channel, c.address, c.address_norm,
            rel.relation
       FROM player_recipients r
       JOIN person_contact_points pcp ON pcp.id = r.person_contact_point_id
       JOIN contact_points c ON c.id = pcp.contact_point_id
       LEFT JOIN person_relationships rel ON rel.id = r.relationship_id
      WHERE r.player_id = $1 ${req.query.open === 'true' ? 'AND r.ended_on IS NULL' : ''}
      ORDER BY r.started_on, r.set_at, r.id`,
    [id]
  );
  res.json({ data: rows });
}));

// POST /player-recipients { player_id, person_contact_point_id, relationship_id?, started_on? }
router.post('/player-recipients', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['player_id', 'person_contact_point_id', 'relationship_id', 'started_on']);
  const playerId = uuid(b.player_id, 'player_id');
  const pcpId = uuid(b.person_contact_point_id, 'person_contact_point_id');
  const relId = b.relationship_id == null ? null : uuid(b.relationship_id, 'relationship_id');
  const startedOn = date(b.started_on, 'started_on') ?? today();
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), (q) =>
    createRecipient(q, actor, { player_id: playerId, person_contact_point_id: pcpId, relationship_id: relId, started_on: startedOn })
      .catch((e) => { throw e.status === 404 ? Object.assign(e, { status: 422, code: 'UNKNOWN_PLAYER', message: 'player_id does not exist' }) : e; })
  );
  res.status(201).json({ data: row });
}));

// POST /player-recipients/:id/end { ended_on? }
router.post('/player-recipients/:id/end', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['ended_on']);
  const day = date(b.ended_on, 'ended_on') ?? today();
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query(`SELECT ${REC_COLS} FROM player_recipients WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound('Recipient link');
    if (rows[0].ended_on) throw conflict('RECIPIENT_ENDED', 'That link has already ended');
    if (day < rows[0].started_on) throw badRequest(`ended_on cannot be before started_on (${rows[0].started_on})`);
    const done = await endRecipients(q, actor, day, 'id = $1', [id]);
    if (!done[0]) throw conflict('RECIPIENT_ENDED', 'That link has already ended');
    return done[0];
  });
  res.json({ data: row });
}));
