// Staff view of suppressions (opt-outs, blocks, bounces, complaints). All of it is per ADDRESS.
//   GET    /suppressions?q=&scope=&source=&limit=&offset=   list and search
//   GET    /suppressions/:id                                one row, the people who own the address, and its history
//   POST   /suppressions {address, scope, reason_code?, reason_text?}   staff stop mail to an address
//   DELETE /suppressions/:id                                admin only. Refused for bounce and complaint rows (409 PROTECTED_SOURCE).
import { Router } from 'express';
import { actorOf, adminOnly, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { addEvent, addSuppression, contactById, REASONS, type Reason } from '../lib/suppress.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, normEmail, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

const SCOPES = ['marketing', 'all'] as const;
const SOURCES = ['link', 'one_click', 'staff', 'bounce', 'complaint'] as const;
const PROTECTED = ['bounce', 'complaint'];
const COLS = `s.id, s.channel, s.address_norm, s.contact_point_id, s.scope, s.source, s.reason_code, s.reason_text, s.send_id, s.set_by, s.created_at, s.updated_at`;

/** The people who own each address, for the list ("shared": one row, two names). */
async function ownersOf(cpIds: string[]): Promise<Map<string, any[]>> {
  const out = new Map<string, any[]>();
  if (!cpIds.length) return out;
  const { rows } = await getStore().query(
    `SELECT l.contact_point_id, p.id AS person_id, p.first_name, p.last_name
       FROM person_contact_points l JOIN people p ON p.id = l.person_id
      WHERE l.contact_point_id = ANY($1::uuid[]) AND l.removed_at IS NULL ORDER BY p.last_name, p.first_name, p.id`,
    [cpIds]
  );
  for (const r of rows) out.set(r.contact_point_id, [...(out.get(r.contact_point_id) ?? []), { id: r.person_id, first_name: r.first_name, last_name: r.last_name }]);
  return out;
}

router.get('/suppressions', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req);
  const where: string[] = [];
  const params: unknown[] = [];
  const scope = oneOf(req.query.scope, 'scope', SCOPES);
  const source = oneOf(req.query.source, 'source', SOURCES);
  if (scope) { params.push(scope); where.push(`s.scope = $${params.length}`); }
  if (source) { params.push(source); where.push(`s.source = $${params.length}`); }
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 100) : '';
  if (q) {
    // Escape % and _ so a search for "100%" is a text search, not a pattern.
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`s.address_norm LIKE $${params.length} ESCAPE '\\'`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (await getStore().query(`SELECT COUNT(*)::int AS n FROM mail_suppressions s ${w}`, params)).rows[0].n;
  const { rows } = await getStore().query(
    `SELECT ${COLS}, c.address FROM mail_suppressions s LEFT JOIN contact_points c ON c.id = s.contact_point_id ${w} ORDER BY s.created_at DESC, s.id LIMIT ${limit} OFFSET ${offset}`,
    params
  );
  const owners = await ownersOf([...new Set(rows.map((r) => r.contact_point_id).filter(Boolean))]);
  res.json({ data: rows.map((r) => ({ ...r, people: owners.get(r.contact_point_id) ?? [] })), total, limit, offset });
}));

router.get('/suppressions/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${COLS}, c.address FROM mail_suppressions s LEFT JOIN contact_points c ON c.id = s.contact_point_id WHERE s.id = $1`, [id]);
  if (!rows[0]) throw notFound('Suppression');
  const owners = await ownersOf([rows[0].contact_point_id].filter(Boolean));
  const events = rows[0].contact_point_id
    ? (await getStore().query(`SELECT id, event, scope, source, reason_code, send_id, person_id, actor, created_at FROM mail_contact_events WHERE contact_point_id = $1 ORDER BY created_at DESC, id LIMIT 100`, [rows[0].contact_point_id])).rows
    : [];
  res.json({ data: { ...rows[0], people: owners.get(rows[0].contact_point_id) ?? [], events } });
}));

router.post('/suppressions', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['address', 'scope', 'reason_code', 'reason_text', 'person_id']);
  const norm = normEmail(b.address);
  if (!norm) throw badRequest('address must be one email address', 'BAD_EMAIL');
  const scope = oneOf(b.scope, 'scope', SCOPES, { required: true })!;
  const reason = (oneOf(b.reason_code, 'reason_code', REASONS) ?? 'other') as Reason;
  const reasonText = text(b.reason_text, 'reason_text', { max: 200 });
  const personId = b.person_id === undefined ? null : uuid(b.person_id, 'person_id');
  const actor = actorOf(req);

  const out = await inTransaction(getStore(), async (q) => {
    // Staff may stop mail to an address nobody has added yet (someone writes in and asks).
    await q.query(`INSERT INTO contact_points (channel, address, address_norm) VALUES ('email', $1, $1) ON CONFLICT (channel, address_norm) DO NOTHING`, [norm]);
    const cp = (await q.query(`SELECT id FROM contact_points WHERE channel = 'email' AND address_norm = $1`, [norm])).rows[0];
    const contact = (await contactById(q, cp.id))!;
    const r = await addSuppression(q, { contact, scope, source: 'staff', reason_code: reason, reason_text: reasonText, set_by: actor, person_id: personId });
    return r;
  });
  res.status(out.created ? 201 : 200).json({ data: out.row, created: out.created });
}));

router.delete('/suppressions/:id', adminOnly(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const actor = actorOf(req);
  await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query(`SELECT id, contact_point_id, channel, scope, source FROM mail_suppressions WHERE id = $1`, [id]);
    const row = rows[0];
    if (!row) throw notFound('Suppression');
    if (PROTECTED.includes(row.source)) throw conflict('PROTECTED_SOURCE', 'A bounce or a complaint cannot be removed here. The address does not work, or the person marked mail as spam.');
    await q.query(`DELETE FROM mail_suppressions WHERE id = $1`, [id]);
    if (row.contact_point_id) await addEvent(q, { contact_point_id: row.contact_point_id, channel: row.channel, event: 'staff_removed', scope: row.scope, source: row.source, actor });
  });
  res.status(204).end();
}));
