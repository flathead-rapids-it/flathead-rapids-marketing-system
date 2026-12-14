// Apply and undo. Both work in slices: a call does as many chunks as fit in a time budget and says whether it is done.
// The caller (the browser) calls again until done. This keeps every request well under the API's 29 second limit
// (a 5,000 row file is a few thousand statements on DSQL).
//
// Apply never decides anything: it carries out the ops of the plan (plan.ts), one chunk per transaction.
// A chunk is at most CHUNK_PEOPLE people or CHUNK_OTHER other ops. DSQL allows 3,000 row writes per transaction,
// and every insert also writes its index entries, audit row and change row, so the other chunks are smaller.
// A stopped apply (timeout, crash) is carried on by the next call: the plan is made again and skips what exists.
import { writeAudit } from '../audit.js';
import { today } from '../clock.js';
import type { Queryable, Store } from '../db.js';
import { HttpError } from '../errors.js';
import { createRecipient, endRecipients, endRelationship, touchPerson } from '../people.js';
import { MAX_POSTAL_PER_PERSON, postalKey } from '../postal.js';
import { inTransaction, MAX_ADDRESSES_PER_PERSON, MAX_PHONES_PER_PERSON } from '../tx.js';
import { COUNT_KEYS, loadLookup, planImport, type CountKey, type Decision, type Plan, type PlanRowIn } from './plan.js';

export const CHUNK_PEOPLE = 200;
export const CHUNK_OTHER = 100;
export const LEASE_SECONDS = 60;

export const importActor = (importId: string) => `import:${importId}`;

export async function loadRows(q: Queryable, importId: string): Promise<PlanRowIn[]> {
  const { rows } = await q.query(`SELECT row_no, data, issues, decision, person_id FROM mail_import_rows WHERE import_id = $1 ORDER BY row_no`, [importId]);
  return rows.map((r) => {
    const ok = r.data && r.data.row_no !== undefined;
    return {
      row_no: r.row_no,
      line: r.data.line ?? r.row_no + 1,
      ref: r.data.ref ?? '',
      name: r.data.name ?? '',
      data: ok ? r.data : null,
      errors: r.issues?.errors ?? [],
      warnings: r.issues?.warnings ?? [],
      decision: (r.decision ?? null) as Decision | null,
      person_id: r.person_id ?? null,
    };
  });
}

export async function computePlan(q: Queryable, importId: string): Promise<Plan> {
  const rows = await loadRows(q, importId);
  const lk = await loadLookup(q, rows);
  return planImport(rows, lk, today());
}

export interface SliceResult { done: boolean; counts: Record<string, number>; status: string }

/** Takes the lease (one apply or undo at a time). 409 when another call holds it. */
export async function takeLease(store: Store, importId: string, from: string[], to: string, actor: string): Promise<any> {
  const { rows } = await store.query(
    `UPDATE mail_imports SET status = $2, lease_until = NOW() + ($3 || ' seconds')::interval, updated_at = NOW(), last_error = NULL,
            applied_by = CASE WHEN $2 = 'applying' THEN COALESCE(applied_by, $4) ELSE applied_by END
      WHERE id = $1 AND status = ANY($5::text[]) AND (lease_until IS NULL OR lease_until < NOW()) RETURNING *`,
    [importId, to, String(LEASE_SECONDS), actor, from]
  );
  if (!rows[0]) throw new HttpError(409, 'IMPORT_BUSY', 'This import is being applied right now, or it is not in a state that allows this');
  return rows[0];
}

async function addCounts(q: Queryable, importId: string, add: Record<string, number>): Promise<void> {
  const { rows } = await q.query(`SELECT applied_counts FROM mail_imports WHERE id = $1`, [importId]);
  const cur = rows[0]?.applied_counts ?? {};
  for (const [k, v] of Object.entries(add)) cur[k] = (cur[k] ?? 0) + v;
  await q.query(`UPDATE mail_imports SET applied_counts = $2, updated_at = NOW() WHERE id = $1`, [importId, JSON.stringify(cur)]);
}

const change = (q: Queryable, importId: string, entity: string, entityId: string, personId: string | null, rowNo: number | null, detail: unknown = {}) =>
  q.query(`INSERT INTO mail_import_changes (import_id, entity, entity_id, person_id, row_no, detail) VALUES ($1, $2, $3, $4, $5, $6)`,
    [importId, entity, entityId, personId, rowNo, JSON.stringify(detail)]);

function* chunks<T>(a: T[], n: number): Generator<T[]> {
  for (let i = 0; i < a.length; i += n) yield a.slice(i, i + n);
}

/** Runs the plan. `deadline` is a ms timestamp: no new chunk starts after it. */
export async function applySlice(store: Store, importId: string, plan: Plan, deadline: number, now: () => number = Date.now): Promise<SliceResult> {
  const actor = importActor(importId);
  const total: Record<string, number> = {};
  const bump = (k: string, v = 1) => { total[k] = (total[k] ?? 0) + v; };
  const personIds = new Map<string, string>(); // row:<n> -> id
  const pid = (ref: string): string => (ref.startsWith('row:') ? personIds.get(ref) ?? '' : ref);
  const cpIds = new Map<string, string>();
  const pcpIds = new Map<string, string>(); // `${person id}|${norm}`
  let timedOut = false;
  let ranOne = false; // every call does at least one chunk, so a tiny budget still makes progress

  const run = async (items: any[], size: number, fn: (q: Queryable, batch: any[], c: Record<string, number>) => Promise<void>) => {
    for (const batch of chunks(items, size)) {
      if (ranOne && now() > deadline) { timedOut = true; return; }
      ranOne = true;
      const c: Record<string, number> = {};
      await inTransaction(store, async (q) => {
        for (const k of Object.keys(c)) delete c[k];
        await fn(q, batch, c);
        await addCounts(q, importId, c);
      });
      for (const [k, v] of Object.entries(c)) bump(k, v);
    }
  };

  // A. people (new, then fill blanks of known people)
  await run(plan.ops.people, CHUNK_PEOPLE, async (q, batch, c) => {
    for (const op of batch) {
      const { rows } = await q.query(
        `INSERT INTO people (first_name, last_name, birth_year, is_player, gender, source, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, 'csv', $6, $6) RETURNING id`,
        [op.first_name, op.last_name, op.birth_year, op.is_player, op.gender, actor]
      );
      const id = rows[0].id;
      personIds.set(op.key, id);
      await q.query(`UPDATE mail_import_rows SET person_id = $3 WHERE import_id = $1 AND row_no = $2`, [importId, op.row_no, id]);
      await writeAudit(q, { entity: 'person', entity_id: id, person_id: id, action: 'create', actor, changes: { first_name: [null, op.first_name], last_name: [null, op.last_name], birth_year: [null, op.birth_year], is_player: [null, op.is_player], gender: [null, op.gender], source: [null, 'csv'] } });
      await change(q, importId, 'person', id, id, op.row_no);
      c.people_created = (c.people_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);
  await run(plan.ops.fills, CHUNK_PEOPLE, async (q, batch, c) => {
    for (const op of batch) {
      const changes: Record<string, unknown[]> = {};
      if (op.birth_year !== undefined) {
        const r = await q.query(`UPDATE people SET birth_year = $2, updated_at = NOW(), updated_by = $3 WHERE id = $1 AND birth_year IS NULL`, [op.person_id, op.birth_year, actor]);
        if (r.rowCount) changes.birth_year = [null, op.birth_year];
      }
      if (op.gender !== undefined) {
        const r = await q.query(`UPDATE people SET gender = $2, updated_at = NOW(), updated_by = $3 WHERE id = $1 AND gender IS NULL`, [op.person_id, op.gender, actor]);
        if (r.rowCount) changes.gender = [null, op.gender];
      }
      if (op.is_player) {
        const r = await q.query(`UPDATE people SET is_player = true, updated_at = NOW(), updated_by = $2 WHERE id = $1 AND is_player = false`, [op.person_id, actor]);
        if (r.rowCount) changes.is_player = [false, true];
      }
      if (!Object.keys(changes).length) continue;
      await writeAudit(q, { entity: 'person', entity_id: op.person_id, person_id: op.person_id, action: 'update', actor, changes });
      await change(q, importId, 'person_fill', op.person_id, op.person_id, op.row_no, changes);
      c.people_filled = (c.people_filled ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);

  // B. addresses, then the links from people to them
  await run(plan.ops.cps, CHUNK_OTHER, async (q, batch, c) => {
    for (const op of batch) {
      const ins = await q.query(`INSERT INTO contact_points (channel, address, address_norm) VALUES ('email', $1, $2) ON CONFLICT (channel, address_norm) DO NOTHING RETURNING id`, [op.address, op.norm]);
      if (!ins.rows[0]) continue;
      await writeAudit(q, { entity: 'email', entity_id: ins.rows[0].id, person_id: null, action: 'create', actor, changes: { address_norm: [null, op.norm] } });
      await change(q, importId, 'contact_point', ins.rows[0].id, null, op.row_no);
      c.addresses_created = (c.addresses_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);
  const cpId = async (q: Queryable, norm: string): Promise<string> => {
    let id = cpIds.get(norm);
    if (!id) { id = (await q.query(`SELECT id FROM contact_points WHERE channel = 'email' AND address_norm = $1`, [norm])).rows[0]?.id; if (id) cpIds.set(norm, id); }
    return id ?? '';
  };
  await run(plan.ops.pcps, CHUNK_OTHER, async (q, batch, c) => {
    for (const op of batch) {
      const person = pid(op.person);
      const cp = await cpId(q, op.norm);
      if (!person || !cp) continue;
      const { rows: ex } = await q.query(`SELECT id FROM person_contact_points WHERE person_id = $1 AND contact_point_id = $2`, [person, cp]);
      if (ex[0]) { pcpIds.set(`${person}|${op.norm}`, ex[0].id); continue; }
      const { rows: n } = await q.query(`SELECT COUNT(*)::int AS n FROM person_contact_points WHERE person_id = $1 AND removed_at IS NULL`, [person]);
      if (n[0].n >= MAX_ADDRESSES_PER_PERSON) continue;
      const { rows } = await q.query(
        `INSERT INTO person_contact_points (person_id, contact_point_id, label, priority, is_primary, added_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [person, cp, op.label, op.priority, op.is_primary, actor]
      );
      pcpIds.set(`${person}|${op.norm}`, rows[0].id);
      await writeAudit(q, { entity: 'person_email', entity_id: rows[0].id, person_id: person, action: 'create', actor, changes: { contact_point_id: [null, cp], label: [null, op.label], is_primary: [null, op.is_primary] } });
      await change(q, importId, 'person_contact_point', rows[0].id, person, op.row_no);
      c.address_links_created = (c.address_links_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);

  // B2. phone numbers (contact point channel sms) and postal addresses. Club records: nothing here is read by a send.
  await run(plan.ops.phones, CHUNK_OTHER, async (q, batch, c) => {
    for (const op of batch) {
      const person = pid(op.person);
      if (!person) continue;
      const ins = await q.query(`INSERT INTO contact_points (channel, address, address_norm) VALUES ('sms', $1, $2) ON CONFLICT (channel, address_norm) DO NOTHING RETURNING id`, [op.address, op.norm]);
      let cp = ins.rows[0]?.id as string | undefined;
      if (cp) {
        await writeAudit(q, { entity: 'email', entity_id: cp, person_id: null, action: 'create', actor, changes: { channel: [null, 'sms'], address_norm: [null, op.norm] } });
        await change(q, importId, 'contact_point', cp, null, op.row_no, { channel: 'sms' });
      } else cp = (await q.query(`SELECT id FROM contact_points WHERE channel = 'sms' AND address_norm = $1`, [op.norm])).rows[0]?.id;
      if (!cp) continue;
      const { rows: ex } = await q.query(`SELECT id FROM person_contact_points WHERE person_id = $1 AND contact_point_id = $2`, [person, cp]);
      if (ex[0]) continue;
      const { rows: n } = await q.query(`SELECT COUNT(*)::int AS n FROM person_contact_points p JOIN contact_points k ON k.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL AND k.channel = 'sms'`, [person]);
      if (n[0].n >= MAX_PHONES_PER_PERSON) continue;
      const { rows } = await q.query(`INSERT INTO person_contact_points (person_id, contact_point_id, label, added_by) VALUES ($1, $2, 'mobile', $3) RETURNING id`, [person, cp, actor]);
      await writeAudit(q, { entity: 'person_email', entity_id: rows[0].id, person_id: person, action: 'create', actor, changes: { contact_point_id: [null, cp], channel: [null, 'sms'], label: [null, 'mobile'] } });
      await change(q, importId, 'person_contact_point', rows[0].id, person, op.row_no, { channel: 'sms' });
      c.phones_created = (c.phones_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);
  await run(plan.ops.postals, CHUNK_OTHER, async (q, batch, c) => {
    for (const op of batch) {
      const person = pid(op.person);
      if (!person) continue;
      const { rows: have } = await q.query(`SELECT kind, line1, line2, postal_code, country FROM person_postal_addresses WHERE person_id = $1 AND removed_at IS NULL`, [person]);
      if (have.length >= MAX_POSTAL_PER_PERSON || have.some((r) => postalKey(r.kind, r) === postalKey(op.kind, op))) continue;
      const { rows } = await q.query(
        `INSERT INTO person_postal_addresses (person_id, kind, line1, line2, city, region, postal_code, country, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
        [person, op.kind, op.line1, op.line2, op.city, op.region, op.postal_code, op.country, actor]);
      await writeAudit(q, { entity: 'person', entity_id: rows[0].id, person_id: person, action: 'create', actor, changes: { postal_address_id: [null, rows[0].id], kind: [null, op.kind], line1: [null, op.line1], city: [null, op.city], postal_code: [null, op.postal_code] } });
      // The import log's entity list cannot grow on DSQL, so the address is recorded as a person_fill whose detail names it.
      await change(q, importId, 'person_fill', person, person, op.row_no, { postal_address_id: rows[0].id });
      c.postal_addresses_created = (c.postal_addresses_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);

  // C. relationships (the player row is written once per chunk, so two racing imports meet on it: see touchPerson)
  await run(plan.ops.rels, CHUNK_OTHER, async (q, batch, c) => {
    const touched = new Set<string>();
    for (const op of batch) {
      const player = pid(op.player);
      const contact = pid(op.contact);
      if (!player || !contact) continue;
      if (!touched.has(player)) { await touchPerson(q, player, actor, 'Player'); touched.add(player); }
      const { rows: open } = await q.query(`SELECT id FROM person_relationships WHERE player_id = $1 AND contact_id = $2 AND relation = $3 AND (ended_on IS NULL OR started_on = $4)`, [player, contact, op.relation, op.started_on]);
      if (open[0]) continue;
      const { rows } = await q.query(
        `INSERT INTO person_relationships (player_id, contact_id, relation, started_on, set_by, source) VALUES ($1, $2, $3, $4, $5, 'csv') RETURNING id`,
        [player, contact, op.relation, op.started_on, actor]
      );
      await writeAudit(q, { entity: 'relationship', entity_id: rows[0].id, person_id: player, action: 'create', actor, changes: { contact_id: [null, contact], relation: [null, op.relation], started_on: [null, op.started_on] } });
      await change(q, importId, 'relationship', rows[0].id, player, op.row_no);
      c.relationships_created = (c.relationships_created ?? 0) + 1;
    }
  });
  if (timedOut) return finish(false);

  // D. who gets mail about whom
  await run(plan.ops.recs, CHUNK_OTHER, async (q, batch, c) => {
    const touched = new Set<string>();
    for (const op of batch) {
      const player = pid(op.player);
      const owner = pid(op.owner);
      if (!player || !owner) continue;
      let pcp = pcpIds.get(`${owner}|${op.norm}`);
      if (!pcp) {
        pcp = (await q.query(`SELECT p.id FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE p.person_id = $1 AND c.channel = 'email' AND c.address_norm = $2 AND p.removed_at IS NULL`, [owner, op.norm])).rows[0]?.id;
        if (!pcp) continue;
      }
      let relId: string | null = null;
      if (op.relation) {
        relId = (await q.query(`SELECT id FROM person_relationships WHERE player_id = $1 AND contact_id = $2 AND relation = $3 AND ended_on IS NULL`, [player, owner, op.relation])).rows[0]?.id ?? null;
        if (!relId) continue;
      }
      if (!touched.has(player)) { await touchPerson(q, player, actor, 'Player'); touched.add(player); }
      // already linked, in any state: the plan said "make it", but a stopped run may have made it
      const { rows: have } = await q.query(`SELECT id FROM player_recipients WHERE player_id = $1 AND person_contact_point_id = $2 AND relationship_id IS NOT DISTINCT FROM $3`, [player, pcp, relId]);
      if (have[0]) continue;
      try {
        const rec = await createRecipient(q, actor, { player_id: player, person_contact_point_id: pcp, relationship_id: relId, started_on: op.started_on }, true);
        await change(q, importId, 'player_recipient', rec.id, player, op.row_no);
        c.recipient_links_created = (c.recipient_links_created ?? 0) + 1;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e; // a rule said no: skip this link, the plan shows it again next time
      }
    }
  });
  return finish(!timedOut);

  async function finish(done: boolean): Promise<SliceResult> {
    return { done, counts: total, status: done ? 'applied' : 'applying' };
  }
}

export const countsOf = (plan: Plan): Record<CountKey, number> => Object.fromEntries(COUNT_KEYS.map((k) => [k, plan.counts[k]])) as Record<CountKey, number>;

// ---------------------------------------------------------------------------------------------------------------
// Undo. Nothing is deleted. What the import made is closed the way staff would close it:
//   mail links and relationships are ended (reason data_fix), address links are removed (reason data_fix),
//   people the import created are archived, and blanks it filled are blanked again if still what the import wrote.
// Address rows (contact_points) stay: they belong to the address, not to the import, and opt-outs attach to them.
const UNDO_ORDER = ['player_recipient', 'relationship', 'person_contact_point', 'contact_point', 'person_fill', 'person'] as const;

export async function undoSlice(store: Store, importId: string, deadline: number, now: () => number = Date.now): Promise<{ done: boolean; undone: Record<string, number> }> {
  const actor = importActor(importId);
  const undone: Record<string, number> = {};
  const day = today();
  for (const entity of UNDO_ORDER) {
    for (;;) {
      if (now() > deadline) return { done: false, undone };
      const { rows: batch } = await store.query(
        `SELECT id, entity_id, person_id, detail FROM mail_import_changes WHERE import_id = $1 AND entity = $2 AND undone_at IS NULL ORDER BY created_at, id LIMIT $3`,
        [importId, entity, CHUNK_OTHER]
      );
      if (!batch.length) break;
      await inTransaction(store, async (q) => {
        for (const ch of batch) {
          if (entity === 'player_recipient') {
            await endRecipients(q, actor, day, 'id = $1', [ch.entity_id]);
          } else if (entity === 'relationship') {
            const { rows } = await q.query(`SELECT to_char(started_on, 'YYYY-MM-DD') AS s FROM person_relationships WHERE id = $1`, [ch.entity_id]);
            if (rows[0]) await endRelationship(q, actor, ch.entity_id, rows[0].s > day ? rows[0].s : day, 'data_fix');
          } else if (entity === 'person_contact_point') {
            const r = await q.query(`UPDATE person_contact_points SET removed_at = NOW(), removed_by = $2, removed_reason = 'data_fix' WHERE id = $1 AND removed_at IS NULL`, [ch.entity_id, actor]);
            if (r.rowCount) {
              await endRecipients(q, actor, day, 'person_contact_point_id = $1', [ch.entity_id]);
              await writeAudit(q, { entity: 'person_email', entity_id: ch.entity_id, person_id: ch.person_id, action: 'update', actor, changes: { removed_at: [null, 'data_fix'] } });
            }
          } else if (entity === 'person_fill') {
            const d = ch.detail ?? {};
            const back: Record<string, unknown[]> = {};
            if (d.birth_year) {
              const r = await q.query(`UPDATE people SET birth_year = NULL, updated_by = $3, updated_at = NOW() WHERE id = $1 AND birth_year = $2`, [ch.entity_id, d.birth_year[1], actor]);
              if (r.rowCount) back.birth_year = [d.birth_year[1], null];
            }
            if (d.gender) {
              const r = await q.query(`UPDATE people SET gender = NULL, updated_by = $3, updated_at = NOW() WHERE id = $1 AND gender = $2`, [ch.entity_id, d.gender[1], actor]);
              if (r.rowCount) back.gender = [d.gender[1], null];
            }
            if (d.postal_address_id) {
              const r = await q.query(`UPDATE person_postal_addresses SET removed_at = NOW(), removed_by = $2, removed_reason = 'data_fix', updated_at = NOW(), updated_by = $2 WHERE id = $1 AND removed_at IS NULL`, [d.postal_address_id, actor]);
              if (r.rowCount) await writeAudit(q, { entity: 'person', entity_id: d.postal_address_id, person_id: ch.entity_id, action: 'end', actor, changes: { postal_address_id: [d.postal_address_id, d.postal_address_id], removed_reason: [null, 'data_fix'] } });
            }
            if (d.is_player) {
              // Only while the person has no relationship or mail link that needs the flag.
              const r = await q.query(
                `UPDATE people SET is_player = false, updated_by = $2, updated_at = NOW()
                  WHERE id = $1 AND is_player AND NOT EXISTS (SELECT 1 FROM person_relationships WHERE player_id = $1 AND ended_on IS NULL)`, [ch.entity_id, actor]);
              if (r.rowCount) back.is_player = [true, false];
            }
            if (Object.keys(back).length) await writeAudit(q, { entity: 'person', entity_id: ch.entity_id, person_id: ch.entity_id, action: 'update', actor, changes: back });
          } else if (entity === 'person') {
            const r = await q.query(`UPDATE people SET status = 'archived', updated_by = $2, updated_at = NOW() WHERE id = $1 AND status = 'active'`, [ch.entity_id, actor]);
            if (r.rowCount) await writeAudit(q, { entity: 'person', entity_id: ch.entity_id, person_id: ch.entity_id, action: 'archive', actor, changes: { status: ['active', 'archived'] } });
          }
          await q.query(`UPDATE mail_import_changes SET undone_at = NOW() WHERE id = $1`, [ch.id]);
          undone[entity] = (undone[entity] ?? 0) + 1;
        }
      });
    }
  }
  return { done: true, undone };
}
