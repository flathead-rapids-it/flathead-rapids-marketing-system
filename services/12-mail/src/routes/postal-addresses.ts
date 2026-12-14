// Physical (postal) addresses of a person. CLUB RECORDS ONLY: no sending code reads this table, so a postal address
// never changes who gets an email. A row is closed with removed_at, never deleted. Every change writes people_audit_log
// (entity 'person', because the audit table's entity list cannot grow on DSQL: the row says which address in changes.postal_address_id).
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { diff, writeAudit } from '../lib/audit.js';
import type { Queryable } from '../lib/db.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { assertLinkable, touchPerson } from '../lib/people.js';
import { checkPostal, MAX_POSTAL_PER_PERSON, postalKey, type Postal } from '../lib/postal.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, oneOf, onlyKeys } from '../lib/validate.js';

export const router = Router();


export const KINDS = ['home', 'mailing', 'other'] as const;
const REMOVE_REASONS = ['changed', 'not_theirs', 'requested', 'data_fix'] as const;
const FIELDS = ['line1', 'line2', 'city', 'region', 'postal_code', 'country'] as const;
export const POSTAL_COLS = 'id, person_id, kind, line1, line2, city, region, postal_code, country, created_by, created_at, updated_by, updated_at, removed_at, removed_by, removed_reason';

export async function postalOf(q: Queryable, personId: string, includeRemoved: boolean): Promise<any[]> {
  const { rows } = await q.query(
    `SELECT ${POSTAL_COLS} FROM person_postal_addresses WHERE person_id = $1 ${includeRemoved ? '' : 'AND removed_at IS NULL'} ORDER BY created_at, id`, [personId]);
  return rows;
}

const asText = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw badRequest(`${name} must be text`);
  return v;
};

function readFields(b: Record<string, unknown>, base: Partial<Postal>): Postal {
  const merged: Partial<Postal> = { ...base };
  for (const f of FIELDS) if (f in b) (merged as any)[f] = asText(b[f], f) ?? '';
  const c = checkPostal(merged);
  if ('error' in c) throw badRequest(c.error.message, c.error.code);
  return c.ok;
}

/** 409 when the person already has the same street address of the same kind open. */
async function assertNotDuplicate(q: Queryable, personId: string, kind: string, p: Postal, exceptId: string | null): Promise<void> {
  const { rows } = await q.query(`SELECT ${POSTAL_COLS} FROM person_postal_addresses WHERE person_id = $1 AND removed_at IS NULL`, [personId]);
  const key = postalKey(kind, p);
  if (rows.some((r) => r.id !== exceptId && postalKey(r.kind, r) === key)) throw conflict('POSTAL_ALREADY_LISTED', 'This person already has that address');
}

router.get('/people/:id/postal-addresses', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const store = getStore();
  const { rows } = await store.query('SELECT id FROM people WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Person');
  res.json({ data: await postalOf(store, id, req.query.include_removed === 'true') });
}));

// POST /people/:id/postal-addresses { kind?, line1, line2?, city, region?, postal_code?, country? }
router.post('/people/:id/postal-addresses', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['kind', ...FIELDS]);
  const kind = oneOf(b.kind, 'kind', KINDS) ?? 'home';
  const p = readFields(b, {});
  const actor = actorOf(req);
  const data = await inTransaction(getStore(), async (q) => {
    assertLinkable(await touchPerson(q, personId, actor), 'person');
    const { rows: n } = await q.query(`SELECT COUNT(*)::int AS n FROM person_postal_addresses WHERE person_id = $1 AND removed_at IS NULL`, [personId]);
    if (n[0].n >= MAX_POSTAL_PER_PERSON) throw conflict('TOO_MANY_POSTAL', `A person can have at most ${MAX_POSTAL_PER_PERSON} postal addresses`);
    await assertNotDuplicate(q, personId, kind, p, null);
    const { rows } = await q.query(
      `INSERT INTO person_postal_addresses (person_id, kind, line1, line2, city, region, postal_code, country, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING ${POSTAL_COLS}`,
      [personId, kind, p.line1, p.line2, p.city, p.region, p.postal_code, p.country, actor]);
    await writeAudit(q, { entity: 'person', entity_id: rows[0].id, person_id: personId, action: 'create', actor, changes: { postal_address_id: [null, rows[0].id], kind: [null, kind], ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, [null, v]])) } });
    return rows[0];
  });
  res.status(201).json({ data });
}));

// PATCH /people/:id/postal-addresses/:addrId { kind?, line1?, ... }. The old values stay in the audit log.
router.patch('/people/:id/postal-addresses/:addrId', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const addrId = uuid(req.params.addrId, 'addrId');
  const b = bodyObject(req.body);
  onlyKeys(b, ['kind', ...FIELDS]);
  if (!Object.keys(b).length) throw badRequest('Nothing to change');
  const actor = actorOf(req);
  const data = await inTransaction(getStore(), async (q) => {
    await touchPerson(q, personId, actor);
    const { rows: cur } = await q.query(`SELECT ${POSTAL_COLS} FROM person_postal_addresses WHERE id = $1 AND person_id = $2`, [addrId, personId]);
    const before = cur[0];
    if (!before) throw notFound('Postal address');
    if (before.removed_at) throw conflict('POSTAL_REMOVED', 'That address was removed from this person');
    const kind = oneOf(b.kind, 'kind', KINDS) ?? before.kind;
    const p = readFields(b, before);
    const changes = diff(before, { kind, ...p });
    if (!Object.keys(changes).length) return before;
    await assertNotDuplicate(q, personId, kind, p, addrId);
    const { rows } = await q.query(
      `UPDATE person_postal_addresses SET kind = $2, line1 = $3, line2 = $4, city = $5, region = $6, postal_code = $7, country = $8, updated_at = NOW(), updated_by = $9
        WHERE id = $1 RETURNING ${POSTAL_COLS}`,
      [addrId, kind, p.line1, p.line2, p.city, p.region, p.postal_code, p.country, actor]);
    await writeAudit(q, { entity: 'person', entity_id: addrId, person_id: personId, action: 'update', actor, changes: { postal_address_id: [addrId, addrId], ...changes } });
    return rows[0];
  });
  res.json({ data });
}));

// DELETE /people/:id/postal-addresses/:addrId?reason=changed|not_theirs|requested|data_fix . Soft remove.
router.delete('/people/:id/postal-addresses/:addrId', staff(), h(async (req, res) => {
  const personId = uuid(req.params.id, 'id');
  const addrId = uuid(req.params.addrId, 'addrId');
  const reason = oneOf(typeof req.query.reason === 'string' ? req.query.reason : undefined, 'reason', REMOVE_REASONS, { required: true })!;
  const actor = actorOf(req);
  const data = await inTransaction(getStore(), async (q) => {
    await touchPerson(q, personId, actor);
    const { rows: cur } = await q.query(`SELECT id, removed_at FROM person_postal_addresses WHERE id = $1 AND person_id = $2`, [addrId, personId]);
    if (!cur[0]) throw notFound('Postal address');
    if (cur[0].removed_at) throw conflict('POSTAL_REMOVED', 'That address was already removed');
    const { rows } = await q.query(
      `UPDATE person_postal_addresses SET removed_at = NOW(), removed_by = $2, removed_reason = $3, updated_at = NOW(), updated_by = $2 WHERE id = $1 RETURNING ${POSTAL_COLS}`,
      [addrId, actor, reason]);
    await writeAudit(q, { entity: 'person', entity_id: addrId, person_id: personId, action: 'end', actor, changes: { postal_address_id: [addrId, addrId], removed_reason: [null, reason] } });
    return rows[0];
  });
  res.json({ data });
}));
