// People: one table for players and adults (data model v3, 3.1). No age rules.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { diff, writeAudit } from '../lib/audit.js';
import { today } from '../lib/clock.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { endRelationship, getPerson, PERSON_COLS, REC_COLS, REL_COLS } from '../lib/people.js';
import { inTransaction } from '../lib/tx.js';
import { addressesOf } from './addresses.js';
import { phonesOf } from './phones.js';
import { postalOf } from './postal-addresses.js';
import { bodyObject, bool, int, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

export const STATUSES = ['active', 'inactive', 'archived', 'deceased', 'merged'] as const;
const SETTABLE = ['active', 'inactive', 'archived', 'deceased'] as const; // merged is set only by the merge action (later PR)
const CHANNEL_MODES = ['all', 'best'] as const;
export const GENDERS = ['female', 'male'] as const; // NULL = not recorded. Never read by audience or send code.
const SOURCES = ['manual', 'csv', 'upload_suggest', 'consent_match'] as const;

const CREATE_KEYS = ['first_name', 'last_name', 'birth_year', 'is_player', 'channel_mode', 'source', 'notes', 'consent_player_id', 'status', 'gender'];
const PATCH_KEYS = ['first_name', 'last_name', 'birth_year', 'is_player', 'status', 'channel_mode', 'notes', 'consent_player_id', 'gender'];

// GET /people?q=&status=&is_player=&limit=&offset= . Merged people are hidden unless asked for.
router.get('/people', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req);
  const where: string[] = [];
  const params: unknown[] = [];
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status) {
    oneOf(status, 'status', STATUSES);
    params.push(status);
    where.push(`status = $${params.length}`);
  } else {
    where.push(`status <> 'merged'`);
  }
  if (req.query.is_player !== undefined) {
    if (req.query.is_player !== 'true' && req.query.is_player !== 'false') throw badRequest('is_player must be true or false');
    params.push(req.query.is_player === 'true');
    where.push(`is_player = $${params.length}`);
  }
  if (typeof req.query.gender === 'string') {
    if (req.query.gender === 'none') where.push('gender IS NULL');
    else { params.push(oneOf(req.query.gender, 'gender', GENDERS)); where.push(`gender = $${params.length}`); }
  }
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q) {
    // Typed wildcards match literally.
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(first_name || ' ' || last_name ILIKE $${params.length} OR aka::text ILIKE $${params.length})`);
  }
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `SELECT ${PERSON_COLS} FROM people WHERE ${where.join(' AND ')} ORDER BY last_name, first_name, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json({ data: rows, limit, offset });
}));

// POST /people
router.post('/people', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, CREATE_KEYS);
  const actor = actorOf(req);
  const row = {
    first_name: text(b.first_name, 'first_name', { required: true })!,
    last_name: text(b.last_name, 'last_name', { required: true })!,
    birth_year: b.birth_year === null ? null : int(b.birth_year, 'birth_year', 1900, 2100) ?? null, // year only; no rule depends on it
    is_player: bool(b.is_player, 'is_player') ?? false,
    channel_mode: oneOf(b.channel_mode, 'channel_mode', CHANNEL_MODES) ?? 'all',
    source: oneOf(b.source, 'source', SOURCES) ?? 'manual',
    notes: text(b.notes, 'notes', { max: 500 }) ?? null,
    consent_player_id: b.consent_player_id == null ? null : uuid(b.consent_player_id, 'consent_player_id'),
    status: oneOf(b.status, 'status', SETTABLE) ?? 'active',
    gender: b.gender === null ? null : oneOf(b.gender, 'gender', GENDERS) ?? null,
  };
  const created = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query(
      `INSERT INTO people (first_name, last_name, birth_year, is_player, channel_mode, source, notes, consent_player_id, status, gender, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING ${PERSON_COLS}`,
      [row.first_name, row.last_name, row.birth_year, row.is_player, row.channel_mode, row.source, row.notes, row.consent_player_id, row.status, row.gender, actor]
    );
    await writeAudit(q, { entity: 'person', entity_id: rows[0].id, person_id: rows[0].id, action: 'create', actor, changes: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, [null, v]])) });
    return rows[0];
  });
  res.status(201).json({ data: created });
}));

// GET /people/:id : the person with addresses, relationships (both sides) and open recipient links.
// GET /people/lookup?ids=<uuid>,<uuid>... (up to 50). The narrow read for other services and screens that hold only a person id
// (the Faces page): name and status, nothing else. No contact details, no birth data, no notes. Unknown ids are left out.
// Merged people are returned with merged_into_id so the caller can follow it.
router.get('/people/lookup', staff(), h(async (req, res) => {
  // ?merged_into=<id>[&limit=<1..200>&offset=<n>]: the people that were merged into this one, so a caller can find every id a person was
  // known by. Ordered by id, so pages are stable. `limit` is the page size (default and most: 200): a caller keeps asking with offset
  // while a page comes back full (review M-C: a cut list must never look like the whole list).
  if (typeof req.query.merged_into === 'string') {
    const into = uuid(req.query.merged_into, 'merged_into');
    const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 200));
    const offset = Math.min(100_000, Math.max(0, Math.floor(Number(req.query.offset)) || 0));
    const { rows } = await getStore().query('SELECT id, first_name, last_name, status, merged_into_id FROM people WHERE merged_into_id = $1 ORDER BY id LIMIT $2 OFFSET $3', [into, limit, offset]);
    return void res.json({ data: rows, limit, offset });
  }
  const raw = typeof req.query.ids === 'string' ? req.query.ids.split(',').map((x) => x.trim()).filter(Boolean) : [];
  if (!raw.length) throw badRequest('Say which people: ids=<id>,<id>');
  if (raw.length > 50) throw badRequest('At most 50 ids per call');
  const ids = [...new Set(raw.map((x) => uuid(x, 'ids')))];
  const { rows } = await getStore().query(
    `SELECT id, first_name, last_name, status, merged_into_id FROM people WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`,
    ids
  );
  res.json({ data: rows });
}));

router.get('/people/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const store = getStore();
  const person = await getPerson(store, id);
  const [addresses, phones, postal_addresses, asPlayer, asContact, recipients] = await Promise.all([
    addressesOf(store, id, false),
    phonesOf(store, id, false),
    postalOf(store, id, false),
    store.query(`SELECT ${REL_COLS} FROM person_relationships WHERE player_id = $1 ORDER BY started_on DESC, set_at DESC`, [id]),
    store.query(`SELECT ${REL_COLS} FROM person_relationships WHERE contact_id = $1 ORDER BY started_on DESC, set_at DESC`, [id]),
    store.query(`SELECT ${REC_COLS} FROM player_recipients WHERE player_id = $1 AND ended_on IS NULL ORDER BY started_on, id`, [id]),
  ]);
  res.json({ data: { ...person, addresses, phones, postal_addresses, relationships: { as_player: asPlayer.rows, as_contact: asContact.rows }, recipients: recipients.rows } });
}));

// PATCH /people/:id
router.patch('/people/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, PATCH_KEYS);
  const actor = actorOf(req);
  const next: Record<string, unknown> = {};
  if ('first_name' in b) next.first_name = text(b.first_name, 'first_name', { required: true });
  if ('last_name' in b) next.last_name = text(b.last_name, 'last_name', { required: true });
  if ('birth_year' in b) next.birth_year = b.birth_year === null ? null : int(b.birth_year, 'birth_year', 1900, 2100);
  if ('is_player' in b) next.is_player = bool(b.is_player, 'is_player');
  if ('status' in b) next.status = oneOf(b.status, 'status', SETTABLE, { required: true });
  if ('channel_mode' in b) next.channel_mode = oneOf(b.channel_mode, 'channel_mode', CHANNEL_MODES, { required: true });
  if ('notes' in b) next.notes = text(b.notes, 'notes', { max: 500 }) ?? null;
  if ('consent_player_id' in b) next.consent_player_id = b.consent_player_id === null ? null : uuid(b.consent_player_id, 'consent_player_id');
  if ('gender' in b) next.gender = b.gender === null ? null : oneOf(b.gender, 'gender', GENDERS, { required: true });
  if (!Object.keys(next).length) throw badRequest('Nothing to change');

  const out = await inTransaction(getStore(), async (q) => {
    const before = await getPerson(q, id);
    if (before.status === 'merged') throw conflict('PERSON_MERGED', `This person was merged into ${before.merged_into_id}. Edit that person.`);
    const changes = diff(before, next);
    if (!Object.keys(changes).length) return { person: before, ended: [] as any[] };

    // A name change keeps the old name in aka, so search still finds it (data model v3, section 11).
    const set: Record<string, unknown> = { ...next };
    if (changes.first_name || changes.last_name) {
      const old = `${before.first_name} ${before.last_name}`;
      const aka: string[] = Array.isArray(before.aka) ? before.aka : [];
      if (!aka.includes(old)) set.aka = JSON.stringify([...aka, old]);
    }
    const cols = Object.keys(set);
    const { rows } = await q.query(
      `UPDATE people SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, updated_at = NOW(), updated_by = $2 WHERE id = $1 RETURNING ${PERSON_COLS}`,
      [id, actor, ...cols.map((c) => set[c])]
    );
    await writeAudit(q, { entity: 'person', entity_id: id, person_id: id, action: changes.status && next.status === 'archived' ? 'archive' : 'update', actor, changes });

    // A contact who died: their relationships close the same day, with the recipient links (data model v3, section 11).
    const ended: any[] = [];
    if (changes.status && next.status === 'deceased') {
      const { rows: open } = await q.query(`SELECT id FROM person_relationships WHERE contact_id = $1 AND ended_on IS NULL`, [id]);
      for (const r of open) {
        const done = await endRelationship(q, actor, r.id, today(), 'deceased');
        if (done) ended.push(done.rel);
      }
    }
    return { person: rows[0], ended };
  });
  res.json({ data: out.person, ended_relationships: out.ended });
}));

// GET /people/:id/audit : the history of this person and of every link about them (newest first).
router.get('/people/:id/audit', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { limit, offset } = paging(req, 100, 500);
  await getPerson(getStore(), id);
  const { rows } = await getStore().query(
    `SELECT id, entity, entity_id, person_id, action, changes, actor, at FROM people_audit_log WHERE person_id = $1 ORDER BY at DESC, id LIMIT $2 OFFSET $3`,
    [id, limit, offset]
  );
  res.json({ data: rows, limit, offset });
}));

