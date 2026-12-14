// Addresses of a person (data model v3, 3.2 and 3.3).
// An address is ONE contact_points row however many people use it. Each person has their own
// person_contact_points row for it. Opt-out is a fact about the address (later PR), never about a person.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { writeAudit } from '../lib/audit.js';
import { today } from '../lib/clock.js';
import { getStore, type Queryable } from '../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { addressMailState } from '../lib/skip.js';
import { attachSuppressions } from '../lib/suppress.js';
import { assertLinkable, createRecipient, endRecipients, touchPerson } from '../lib/people.js';
import { inTransaction, MAX_ADDRESSES_PER_PERSON } from '../lib/tx.js';
import { bodyObject, bool, int, normEmail, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

const LABELS = ['personal', 'work', 'school', 'home', 'mobile', 'other'] as const;
const REMOVE_REASONS = ['changed', 'not_theirs', 'requested', 'bounced', 'data_fix'] as const;
// link_click, upload_code and sms_code are proven by other flows, never typed in by staff.
const STAFF_VERIFY = ['staff', 'import_attested'] as const;

export const ADDRESS_SELECT = `SELECT p.id, p.person_id, p.contact_point_id, p.label, p.priority, p.is_primary, p.added_by, p.added_at, p.removed_at, p.removed_by, p.removed_reason,
    c.channel, c.address, c.address_norm, c.verified_at, c.verified_method,
    (SELECT COUNT(*) FROM person_contact_points o WHERE o.contact_point_id = p.contact_point_id AND o.person_id <> p.person_id AND o.removed_at IS NULL)::int AS shared_with_count
  FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id`;

// removed, then (from mail_suppressions, M5) bounced, complained, blocked (staff) or opted_out, then verified or unverified.
// `suppressions` lists the rows. Opt-out belongs to the address, so every person who shares it sees the same state.
export const withState = (r: any) => ({ ...r, state: r.removed_at ? 'removed' : addressMailState(r.suppressions) ?? (r.verified_at ? 'verified' : 'unverified'), shared: r.shared_with_count > 0 });

export async function addressesOf(q: Queryable, personId: string, includeRemoved: boolean): Promise<any[]> {
  const { rows } = await q.query(
    `${ADDRESS_SELECT} WHERE p.person_id = $1 AND c.channel = 'email' ${includeRemoved ? '' : 'AND p.removed_at IS NULL'} ORDER BY p.is_primary DESC, p.priority, p.added_at, p.id`,
    [personId]
  );
  await attachSuppressions(q, rows);
  return rows.map(withState);
}

export async function oneAddress(q: Queryable, pcpId: string): Promise<any> {
  const { rows } = await q.query(`${ADDRESS_SELECT} WHERE p.id = $1`, [pcpId]);
  await attachSuppressions(q, rows);
  return withState(rows[0]);
}

/** The person's own link row, 404 unless it exists and belongs to this person (the path ids must fit together). */
async function ownLink(q: Queryable, personId: string, pcpId: string): Promise<any> {
  // Email only: a phone number has its own routes (phones.ts).
  const { rows } = await q.query(
    `SELECT p.id, p.person_id, p.contact_point_id, p.removed_at, p.is_primary, p.label, p.priority FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id
      WHERE p.id = $1 AND p.person_id = $2 AND c.channel = 'email'`, [pcpId, personId]);
  if (!rows[0]) throw notFound('Address');
  return rows[0];
}

router.get('/people/:id/addresses', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const store = getStore();
  const { rows } = await store.query('SELECT id FROM people WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Person');
  res.json({ data: await addressesOf(store, id, req.query.include_removed === 'true') });
}));

// POST /people/:id/addresses { address, channel?, label?, priority?, is_primary?, verified_method?, link_relationship_ids? }
// Adding an address to a contact OFFERS to link it to each open relationship of that contact. The offer comes back in
// `offer`. Nothing is linked unless the caller lists the relationship in link_relationship_ids.
router.post('/people/:id/addresses', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['address', 'channel', 'label', 'priority', 'is_primary', 'verified_method', 'link_relationship_ids']);
  const channel = oneOf(b.channel, 'channel', ['email', 'sms'] as const) ?? 'email';
  if (channel !== 'email') throw badRequest('Only email addresses are enabled', 'CHANNEL_NOT_ENABLED');
  const address = text(b.address, 'address', { required: true, max: 254 })!;
  const norm = normEmail(address);
  if (!norm) throw badRequest('address must be one email address', 'BAD_EMAIL');
  const label = oneOf(b.label, 'label', LABELS) ?? 'personal';
  const priority = int(b.priority, 'priority', 0, 10000) ?? 100;
  const isPrimary = bool(b.is_primary, 'is_primary') ?? false;
  const verifiedMethod = oneOf(b.verified_method, 'verified_method', STAFF_VERIFY);
  const linkIds = b.link_relationship_ids === undefined ? [] : Array.isArray(b.link_relationship_ids) ? b.link_relationship_ids.map((x) => uuid(x, 'link_relationship_ids')) : (() => { throw badRequest('link_relationship_ids must be a list'); })();
  if (linkIds.length > 100) throw badRequest('link_relationship_ids has too many ids');
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    const person = await touchPerson(q, personId, actor);
    assertLinkable(person, 'person');

    const { rows: mine } = await q.query(`SELECT COUNT(*)::int AS n FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL AND c.channel = 'email'`, [personId]);
    if (mine[0].n >= MAX_ADDRESSES_PER_PERSON) throw conflict('TOO_MANY_ADDRESSES', `A person can have at most ${MAX_ADDRESSES_PER_PERSON} addresses`);

    // Find or create the address itself. ON CONFLICT covers two people adding the same address at once.
    let cpId: string;
    const ins = await q.query(
      `INSERT INTO contact_points (channel, address, address_norm) VALUES ('email', $1, $2) ON CONFLICT (channel, address_norm) DO NOTHING RETURNING id`,
      [address, norm]
    );
    if (ins.rows[0]) {
      cpId = ins.rows[0].id;
      await writeAudit(q, { entity: 'email', entity_id: cpId, person_id: personId, action: 'create', actor, changes: { address_norm: [null, norm] } });
    } else {
      cpId = (await q.query(`SELECT id FROM contact_points WHERE channel = 'email' AND address_norm = $1`, [norm])).rows[0].id;
    }
    if (verifiedMethod) {
      await q.query(`UPDATE contact_points SET verified_at = NOW(), verified_method = $2 WHERE id = $1 AND verified_at IS NULL`, [cpId, verifiedMethod]);
    }

    const { rows: existing } = await q.query(`SELECT id, removed_at FROM person_contact_points WHERE person_id = $1 AND contact_point_id = $2`, [personId, cpId]);
    let pcpId: string;
    if (existing[0] && !existing[0].removed_at) throw conflict('ADDRESS_ALREADY_LINKED', 'This person already has that address');
    if (existing[0]) {
      pcpId = existing[0].id;
      await q.query(
        `UPDATE person_contact_points SET removed_at = NULL, removed_by = NULL, removed_reason = NULL, label = $2, priority = $3, is_primary = $4, added_by = $5, added_at = NOW() WHERE id = $1`,
        [pcpId, label, priority, isPrimary, actor]
      );
      await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'reopen', actor, changes: { removed_at: ['removed', null] } });
    } else {
      const r = await q.query(
        `INSERT INTO person_contact_points (person_id, contact_point_id, label, priority, is_primary, added_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [personId, cpId, label, priority, isPrimary, actor]
      );
      pcpId = r.rows[0].id;
      await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'create', actor, changes: { contact_point_id: [null, cpId], label: [null, label], priority: [null, priority], is_primary: [null, isPrimary] } });
    }
    if (isPrimary) await q.query(`UPDATE person_contact_points SET is_primary = false WHERE person_id = $1 AND id <> $2 AND is_primary`, [personId, pcpId]);

    // Link to the relationships the caller ticked. Each id is checked: it must be an open relationship of THIS contact.
    const recipients: any[] = [];
    for (const relId of linkIds) {
      const { rows } = await q.query(`SELECT id, player_id, contact_id, ended_on FROM person_relationships WHERE id = $1`, [relId]);
      const rel = rows[0];
      if (!rel) throw unprocessable('UNKNOWN_RELATIONSHIP', `Relationship ${relId} does not exist`);
      if (rel.contact_id !== personId) throw unprocessable('RELATIONSHIP_OTHER_CONTACT', `Relationship ${relId} is not about this person`);
      if (rel.ended_on) throw unprocessable('RELATIONSHIP_ENDED', `Relationship ${relId} has ended`);
      recipients.push(await createRecipient(q, actor, { player_id: rel.player_id, person_contact_point_id: pcpId, relationship_id: relId, started_on: today() }));
    }

    // The offer: open relationships of this contact that this address is not yet linked to.
    const { rows: offer } = await q.query(
      `SELECT r.id AS relationship_id, r.player_id, r.relation FROM person_relationships r
        WHERE r.contact_id = $1 AND r.ended_on IS NULL
          AND NOT EXISTS (SELECT 1 FROM player_recipients x WHERE x.relationship_id = r.id AND x.person_contact_point_id = $2 AND x.ended_on IS NULL)
        ORDER BY r.set_at, r.id`,
      [personId, pcpId]
    );
    return { address: await oneAddress(q, pcpId), recipients, offer };
  });
  res.status(201).json({ data: out.address, recipients: out.recipients, offer: { open_relationships: out.offer } });
}));

// PATCH /people/:id/addresses/:pcpId { label?, priority?, is_primary?, verified_method? }
router.patch('/people/:id/addresses/:pcpId', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const pcpId = uuid(req.params.pcpId, 'pcpId');
  const b = bodyObject(req.body);
  onlyKeys(b, ['label', 'priority', 'is_primary', 'verified_method']);
  const label = oneOf(b.label, 'label', LABELS);
  const priority = int(b.priority, 'priority', 0, 10000);
  const isPrimary = bool(b.is_primary, 'is_primary');
  const verifiedMethod = oneOf(b.verified_method, 'verified_method', STAFF_VERIFY);
  if (label === undefined && priority === undefined && isPrimary === undefined && !verifiedMethod) throw badRequest('Nothing to change');
  const actor = actorOf(req);

  const data = await inTransaction(getStore(), async (q) => {
    await touchPerson(q, personId, actor);
    const link = await ownLink(q, personId, pcpId);
    if (link.removed_at) throw conflict('ADDRESS_REMOVED', 'That address was removed from this person');
    const changes: Record<string, unknown> = {};
    if (label !== undefined && label !== link.label) changes.label = [link.label, label];
    if (priority !== undefined && priority !== link.priority) changes.priority = [link.priority, priority];
    if (isPrimary !== undefined && isPrimary !== link.is_primary) changes.is_primary = [link.is_primary, isPrimary];
    if (Object.keys(changes).length) {
      await q.query(`UPDATE person_contact_points SET label = COALESCE($2, label), priority = COALESCE($3, priority), is_primary = COALESCE($4, is_primary) WHERE id = $1`, [pcpId, label ?? null, priority ?? null, isPrimary ?? null]);
      if (isPrimary) await q.query(`UPDATE person_contact_points SET is_primary = false WHERE person_id = $1 AND id <> $2 AND is_primary`, [personId, pcpId]);
    }
    if (verifiedMethod) {
      const r = await q.query(`UPDATE contact_points SET verified_at = NOW(), verified_method = $2 WHERE id = $1 AND verified_at IS NULL RETURNING id`, [link.contact_point_id, verifiedMethod]);
      if (r.rows[0]) changes.verified_method = [null, verifiedMethod];
    }
    if (Object.keys(changes).length) await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'update', actor, changes });
    return oneAddress(q, pcpId);
  });
  res.json({ data });
}));

// DELETE /people/:id/addresses/:pcpId?reason=changed|not_theirs|requested|bounced|data_fix
// Soft remove: the row stays for history. Its recipient links end the same day, in the same transaction.
router.delete('/people/:id/addresses/:pcpId', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const pcpId = uuid(req.params.pcpId, 'pcpId');
  const reason = oneOf(typeof req.query.reason === 'string' ? req.query.reason : undefined, 'reason', REMOVE_REASONS, { required: true })!;
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    await touchPerson(q, personId, actor);
    const link = await ownLink(q, personId, pcpId);
    if (link.removed_at) throw conflict('ADDRESS_REMOVED', 'That address was already removed');
    await q.query(`UPDATE person_contact_points SET removed_at = NOW(), removed_by = $2, removed_reason = $3, is_primary = false WHERE id = $1`, [pcpId, actor, reason]);
    await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'end', actor, changes: { removed_reason: [null, reason] } });
    const ended = await endRecipients(q, actor, today(), 'person_contact_point_id = $1', [pcpId]);
    return { address: await oneAddress(q, pcpId), ended };
  });
  res.json({ data: out.address, ended_recipients: out.ended });
}));
