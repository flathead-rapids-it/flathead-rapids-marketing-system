// Phone numbers of a person (data model v3, 3.2). A phone number is a contact_points row with channel 'sms', stored in
// E.164, linked to the person like an email. TEXTING IS NOT BUILT: nothing here asks for consent, sends, or is read by the
// audience resolver (ENABLED_CHANNELS is email). The number is a club record until a later PR turns on text messages.
// Opt-out and bounce state come from mail_suppressions keyed by (channel, address_norm), exactly like email.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { writeAudit } from '../lib/audit.js';
import type { Queryable } from '../lib/db.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { assertLinkable, touchPerson } from '../lib/people.js';
import { attachSuppressions } from '../lib/suppress.js';
import { inTransaction, MAX_PHONES_PER_PERSON } from '../lib/tx.js';
import { bodyObject, normPhone, oneOf, onlyKeys, text } from '../lib/validate.js';
import { ADDRESS_SELECT, withState } from './addresses.js';

export const router = Router();


const LABELS = ['mobile', 'home', 'work', 'other'] as const;
const REMOVE_REASONS = ['changed', 'not_theirs', 'requested', 'data_fix'] as const;

export async function phonesOf(q: Queryable, personId: string, includeRemoved: boolean): Promise<any[]> {
  const { rows } = await q.query(
    `${ADDRESS_SELECT} WHERE p.person_id = $1 AND c.channel = 'sms' ${includeRemoved ? '' : 'AND p.removed_at IS NULL'} ORDER BY p.priority, p.added_at, p.id`,
    [personId]
  );
  await attachSuppressions(q, rows);
  return rows.map(withState);
}

async function onePhone(q: Queryable, pcpId: string): Promise<any> {
  const { rows } = await q.query(`${ADDRESS_SELECT} WHERE p.id = $1`, [pcpId]);
  await attachSuppressions(q, rows);
  return withState(rows[0]);
}

router.get('/people/:id/phones', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const store = getStore();
  const { rows } = await store.query('SELECT id FROM people WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Person');
  res.json({ data: await phonesOf(store, id, req.query.include_removed === 'true') });
}));

// POST /people/:id/phones { phone, label? }
router.post('/people/:id/phones', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['phone', 'label']);
  const raw = text(b.phone, 'phone', { required: true, max: 40 })!;
  const norm = normPhone(raw);
  if (!norm) throw badRequest('phone must be one phone number, like (406) 555-0123 or +14065550123', 'BAD_PHONE');
  const label = oneOf(b.label, 'label', LABELS) ?? 'mobile';
  const actor = actorOf(req);

  const data = await inTransaction(getStore(), async (q) => {
    assertLinkable(await touchPerson(q, personId, actor), 'person');
    const { rows: mine } = await q.query(
      `SELECT COUNT(*)::int AS n FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL AND c.channel = 'sms'`, [personId]);
    if (mine[0].n >= MAX_PHONES_PER_PERSON) throw conflict('TOO_MANY_PHONES', `A person can have at most ${MAX_PHONES_PER_PERSON} phone numbers`);

    let cpId: string;
    const ins = await q.query(
      `INSERT INTO contact_points (channel, address, address_norm) VALUES ('sms', $1, $2) ON CONFLICT (channel, address_norm) DO NOTHING RETURNING id`, [raw, norm]);
    if (ins.rows[0]) {
      cpId = ins.rows[0].id;
      await writeAudit(q, { entity: 'email', entity_id: cpId, person_id: personId, action: 'create', actor, changes: { channel: [null, 'sms'], address_norm: [null, norm] } });
    } else {
      cpId = (await q.query(`SELECT id FROM contact_points WHERE channel = 'sms' AND address_norm = $1`, [norm])).rows[0].id;
    }

    const { rows: existing } = await q.query(`SELECT id, removed_at FROM person_contact_points WHERE person_id = $1 AND contact_point_id = $2`, [personId, cpId]);
    if (existing[0] && !existing[0].removed_at) throw conflict('PHONE_ALREADY_LINKED', 'This person already has that phone number');
    let pcpId: string;
    if (existing[0]) {
      pcpId = existing[0].id;
      await q.query(`UPDATE person_contact_points SET removed_at = NULL, removed_by = NULL, removed_reason = NULL, label = $2, added_by = $3, added_at = NOW() WHERE id = $1`, [pcpId, label, actor]);
      await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'reopen', actor, changes: { removed_at: ['removed', null], channel: [null, 'sms'] } });
    } else {
      const r = await q.query(
        `INSERT INTO person_contact_points (person_id, contact_point_id, label, added_by) VALUES ($1, $2, $3, $4) RETURNING id`, [personId, cpId, label, actor]);
      pcpId = r.rows[0].id;
      await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'create', actor, changes: { contact_point_id: [null, cpId], channel: [null, 'sms'], label: [null, label] } });
    }
    return onePhone(q, pcpId);
  });
  res.status(201).json({ data });
}));

// DELETE /people/:id/phones/:pcpId?reason=changed|not_theirs|requested|data_fix . Soft remove, the row stays for history.
router.delete('/people/:id/phones/:pcpId', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const pcpId = uuid(req.params.pcpId, 'pcpId');
  const reason = oneOf(typeof req.query.reason === 'string' ? req.query.reason : undefined, 'reason', REMOVE_REASONS, { required: true })!;
  const actor = actorOf(req);
  const data = await inTransaction(getStore(), async (q) => {
    await touchPerson(q, personId, actor);
    const { rows } = await q.query(
      `SELECT p.id, p.removed_at FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.id = $1 AND p.person_id = $2 AND c.channel = 'sms'`, [pcpId, personId]);
    if (!rows[0]) throw notFound('Phone number');
    if (rows[0].removed_at) throw conflict('PHONE_REMOVED', 'That phone number was already removed');
    await q.query(`UPDATE person_contact_points SET removed_at = NOW(), removed_by = $2, removed_reason = $3 WHERE id = $1`, [pcpId, actor, reason]);
    await writeAudit(q, { entity: 'person_email', entity_id: pcpId, person_id: personId, action: 'end', actor, changes: { removed_reason: [null, reason], channel: [null, 'sms'] } });
    return onePhone(q, pcpId);
  });
  res.json({ data });
}));
