// Merging two people (GotSport possible duplicates): read both sides, plan (merge-plan.ts), apply in ONE transaction, log, undo.
// Aurora DSQL: a merge writes at most MAX_MERGE_OPS rows (far under the 3,000 row limit of one transaction). Both people rows
// are always written, so two merges that touch the same person conflict (40001) and the later one starts again on fresh data.
// Nothing is deleted. The log (people_merges) keeps the old value of every column the merge changed, which is what Undo uses.
import { createHash } from 'node:crypto';
import { now, today } from '../clock.js';
import { writeAudit } from '../audit.js';
import type { Queryable, Store } from '../db.js';
import { conflict, notFound, unprocessable } from '../errors.js';
import { inTransaction } from '../tx.js';
import { norm } from './parse.js';
import { NOW, planMerge, type Choices, type Op, type Plan, type Side } from './merge-plan.js';

const TABLES: Record<string, string[]> = {
  people: ['first_name', 'last_name', 'gender', 'birth_date', 'birth_year', 'is_player', 'aka', 'notes', 'status', 'merged_into_id', 'updated_by', 'updated_at'],
  person_contact_points: ['person_id', 'is_primary', 'removed_at', 'removed_by', 'removed_reason'],
  person_postal_addresses: ['person_id', 'removed_at', 'removed_by', 'removed_reason'],
  person_relationships: ['player_id', 'contact_id', 'ended_on', 'end_reason', 'ended_by', 'ended_at'],
  player_recipients: ['player_id', 'person_contact_point_id', 'relationship_id', 'ended_on', 'ended_by', 'ended_at'],
  roster_memberships: ['person_id', 'ended_on', 'ended_by', 'ended_at'],
  gs_person_ids: ['person_id'],
  gs_import_rows: ['person_id'],
  mail_group_members: ['person_id'],
  gs_dup_suggestions: ['person_a', 'person_b', 'status', 'decided_by', 'decided_at'],
  people_merges: ['survivor_id'],
};
const DATE_COLS = new Set(['birth_date', 'ended_on']);
const TIME_COLS = new Set(['updated_at', 'updated_by', 'removed_at', 'ended_at', 'decided_at']); // not compared when undoing
const colSql = (c: string) => (DATE_COLS.has(c) ? `to_char(${c}, 'YYYY-MM-DD') AS ${c}` : c);
const param = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);

// ---- reading one side ------------------------------------------------------------------------------------------------
export async function loadSide(q: Queryable, id: string): Promise<Side | null> {
  const person = (await q.query(
    `SELECT id, first_name, last_name, gender, to_char(birth_date, 'YYYY-MM-DD') AS birth_date, birth_year, is_player, aka, notes, status, merged_into_id, updated_by, updated_at FROM people WHERE id = $1`, [id])).rows[0];
  if (!person) return null;
  const pcps = (await q.query(
    `SELECT p.id, p.person_id, p.contact_point_id, p.label, p.is_primary, p.removed_at, p.removed_by, p.removed_reason, k.channel, k.address, k.address_norm
       FROM person_contact_points p JOIN contact_points k ON k.id = p.contact_point_id WHERE p.person_id = $1`, [id])).rows;
  const postal = (await q.query(
    `SELECT id, person_id, kind, line1, line2, city, region, postal_code, country, removed_at, removed_by, removed_reason FROM person_postal_addresses WHERE person_id = $1`, [id])).rows;
  const rels = (await q.query(
    `SELECT id, player_id, contact_id, relation, to_char(started_on, 'YYYY-MM-DD') AS started_on, to_char(ended_on, 'YYYY-MM-DD') AS ended_on, end_reason, ended_by, ended_at
       FROM person_relationships WHERE player_id = $1 OR contact_id = $1`, [id])).rows;
  const recipients = (await q.query(
    `SELECT id, player_id, person_contact_point_id, relationship_id, to_char(started_on, 'YYYY-MM-DD') AS started_on, to_char(ended_on, 'YYYY-MM-DD') AS ended_on, ended_by, ended_at
       FROM player_recipients WHERE player_id = $1 OR person_contact_point_id = ANY($2::uuid[]) OR relationship_id = ANY($3::uuid[])`,
    [id, pcps.map((p) => p.id), rels.map((r) => r.id)])).rows;
  const roster = (await q.query(
    `SELECT id, team_id, person_id, role, to_char(started_on, 'YYYY-MM-DD') AS started_on, to_char(ended_on, 'YYYY-MM-DD') AS ended_on, ended_by, ended_at FROM roster_memberships WHERE person_id = $1`, [id])).rows;
  const gsIds = (await q.query(`SELECT id, kind, ext_id, person_id FROM gs_person_ids WHERE person_id = $1`, [id])).rows;
  const importRows = (await q.query(`SELECT id, person_id FROM gs_import_rows WHERE person_id = $1`, [id])).rows;
  const groups = (await q.query(`SELECT id, group_id, person_id FROM mail_group_members WHERE person_id = $1`, [id])).rows;
  const suggestions = (await q.query(`SELECT id, person_a, person_b, status, decided_by, decided_at FROM gs_dup_suggestions WHERE status = 'open' AND (person_a = $1 OR person_b = $1)`, [id])).rows;
  const priorMerges = (await q.query(`SELECT id, survivor_id FROM people_merges WHERE survivor_id = $1 AND status = 'merged'`, [id])).rows;
  const norms = pcps.map((p) => p.address_norm);
  const sup = norms.length ? (await q.query(`SELECT channel, address_norm FROM mail_suppressions WHERE address_norm = ANY($1::text[])`, [norms])).rows : [];
  return { person, pcps, postal, rels, recipients, roster, gsIds, importRows, groups, suggestions, priorMerges, suppressed: new Set(sup.map((r: any) => `${r.channel}|${r.address_norm}`)) };
}

export const planHash = (survivorId: string, loserId: string, choices: Choices, ops: Op[]): string =>
  createHash('sha256').update(JSON.stringify({ survivorId, loserId, choices, ops: ops.map((o) => [o.table, o.id, o.set]) })).digest('hex').slice(0, 32);

export interface Prepared { plan: Plan; S: Side; L: Side; hash: string }

/** Reads both people and makes the plan. Writes nothing. 404 for an unknown person. */
export async function prepare(q: Queryable, survivorId: string, loserId: string, choices: Choices, actor: string): Promise<Prepared> {
  const S = await loadSide(q, survivorId);
  const L = await loadSide(q, loserId);
  if (!S || !L) throw notFound('Person');
  const plan = planMerge(S, L, choices, today(), actor);
  return { plan, S, L, hash: planHash(survivorId, loserId, choices, plan.ops) };
}

const resolve = (set: Record<string, unknown>, at: string) => Object.fromEntries(Object.entries(set).map(([k, v]) => [k, v === NOW ? at : v]));

async function writeOp(q: Queryable, table: string, id: string, set: Record<string, unknown>): Promise<void> {
  const allowed = TABLES[table];
  const cols = Object.keys(set);
  if (!allowed || cols.some((c) => !allowed.includes(c))) throw new Error(`merge: ${table} ${cols.join(',')} is not allowed`);
  const { rowCount } = await q.query(`UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((c) => param(set[c]))]);
  if (rowCount === 0) throw conflict('MERGE_ROW_GONE', `A row (${table}) is gone. Try again.`);
}

// ---- merge -------------------------------------------------------------------------------------------------------------
export interface MergeInput { suggestionId: string; survivorId: string; choices: Choices; planHash: string; actor: string }

export async function mergePeople(store: Store, input: MergeInput): Promise<{ merge_id: string; summary: Record<string, number> }> {
  return inTransaction(store, async (q) => {
    const sg = (await q.query(`SELECT id, person_a, person_b, status FROM gs_dup_suggestions WHERE id = $1`, [input.suggestionId])).rows[0];
    if (!sg) throw notFound('Suggestion');
    if (sg.status !== 'open') throw conflict('SUGGESTION_CLOSED', `This suggestion is already ${sg.status}.`);
    if (!sg.person_b) throw unprocessable('NO_SECOND_PERSON', 'This suggestion has no second person to merge.');
    if (![sg.person_a, sg.person_b].includes(input.survivorId)) throw unprocessable('SURVIVOR_NOT_IN_PAIR', 'The survivor must be one of the two people in the suggestion.');
    const loserId = sg.person_a === input.survivorId ? sg.person_b : sg.person_a;
    const { plan, S, L, hash } = await prepare(q, input.survivorId, loserId, input.choices, input.actor);
    if (plan.blockers.length) throw unprocessable(plan.blockers[0].code, plan.blockers.map((b) => b.message).join(' '));
    if (hash !== input.planHash) throw conflict('PLAN_CHANGED', 'The records changed since you looked at the plan. Look at it again.');
    // The suggestion row itself may be missing from the loser's list only if it names the loser in person_b = null: not possible here.
    if (!L.suggestions.some((x) => x.id === sg.id)) throw conflict('SUGGESTION_CLOSED', 'This suggestion is no longer open.');
    const at = now().toISOString();
    const done: Op[] = [];
    for (const o of plan.ops) {
      const set = resolve(o.set, at);
      await writeOp(q, o.table, o.id, set);
      done.push({ table: o.table, id: o.id, kind: o.kind, set, before: o.before });
    }
    const l = L.person, s = S.person;
    const summary = { ...plan.counts };
    const { rows } = await q.query(
      `INSERT INTO people_merges (survivor_id, loser_id, suggestion_id, choices, loser_first_name, loser_last_name, loser_gender, loser_birth_date, summary, ops, merged_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11) RETURNING id`,
      [s.id, l.id, sg.id, JSON.stringify(input.choices), l.first_name, l.last_name, l.gender, l.birth_date, JSON.stringify(summary), JSON.stringify(done), input.actor]);
    const mergeId = rows[0].id as string;
    await writeAudit(q, { entity: 'merge', entity_id: mergeId, person_id: s.id, action: 'merge', actor: input.actor, changes: { merged_from: [null, l.id], suggestion_id: [null, sg.id], counts: [null, summary] } });
    await writeAudit(q, { entity: 'merge', entity_id: mergeId, person_id: l.id, action: 'merge', actor: input.actor, changes: { status: [l.status, 'merged'], merged_into_id: [null, s.id] } });
    return { merge_id: mergeId, summary };
  });
}

// ---- undo --------------------------------------------------------------------------------------------------------------
const same = (a: unknown, b: unknown) => JSON.stringify(a instanceof Date ? a.toISOString() : a ?? null) === JSON.stringify(b instanceof Date ? b.toISOString() : b ?? null);

export async function undoMerge(store: Store, mergeId: string, actor: string): Promise<{ merge_id: string; restored: number }> {
  return inTransaction(store, async (q) => {
    const m = (await q.query(`SELECT id, survivor_id, loser_id, suggestion_id, status, ops FROM people_merges WHERE id = $1`, [mergeId])).rows[0];
    if (!m) throw notFound('Merge');
    if (m.status !== 'merged') throw conflict('MERGE_NOT_ACTIVE', 'This merge was already undone.');
    const ops: Op[] = m.ops;
    const changed: { table: string; id: string; column: string }[] = [];
    for (const o of ops) {
      const cols = Object.keys(o.set).filter((c) => !TIME_COLS.has(c));
      if (!cols.length) continue;
      const cur = (await q.query(`SELECT ${cols.map(colSql).join(', ')} FROM ${TABLES[o.table] ? o.table : 'people'} WHERE id = $1`, [o.id])).rows[0];
      for (const c of cols) if (!cur || !same(cur[c], o.set[c])) changed.push({ table: o.table, id: o.id, column: c });
    }
    if (changed.length) {
      throw conflict('MERGE_CHANGED_SINCE', `Cannot undo: ${changed.length} value(s) changed after the merge (${changed.slice(0, 5).map((c) => `${c.table}.${c.column}`).join(', ')}). Undo the later change first, or reverse by hand.`);
    }
    for (const o of [...ops].reverse()) await writeOp(q, o.table, o.id, o.before);
    await q.query(`UPDATE people_merges SET status = 'undone', undone_by = $2, undone_at = NOW() WHERE id = $1`, [mergeId, actor]);
    await writeAudit(q, { entity: 'merge', entity_id: mergeId, person_id: m.survivor_id, action: 'update', actor, changes: { status: ['merged', 'undone'] } });
    await writeAudit(q, { entity: 'merge', entity_id: mergeId, person_id: m.loser_id, action: 'update', actor, changes: { status: ['merged', 'active'], merged_into_id: [m.survivor_id, null] } });
    return { merge_id: mergeId, restored: ops.length };
  });
}

// ---- re-import: recognise a merged person ----------------------------------------------------------------------------
/** The survivor for a name + birth date (+ gender) that was merged away, else null. Follows a chain of merges. */
export async function survivorOfMergedIdentity(q: Queryable, d: { first_name: string; last_name: string; gender: string | null; birth_date: string | null }): Promise<string | null> {
  if (!d.birth_date) return null; // a blank birth date proves nothing: two different people can share a name
  const { rows } = await q.query(
    `SELECT survivor_id, loser_first_name, loser_last_name, loser_gender, to_char(loser_birth_date, 'YYYY-MM-DD') AS dob
       FROM people_merges WHERE status = 'merged' AND lower(loser_last_name) = $1 ORDER BY merged_at`, [d.last_name.trim().toLowerCase()]);
  const hit = rows.find((r) => norm(r.loser_first_name) === norm(d.first_name) && norm(r.loser_last_name) === norm(d.last_name) && r.dob === d.birth_date && (!r.loser_gender || !d.gender || r.loser_gender === d.gender));
  if (!hit) return null;
  let id = hit.survivor_id as string;
  for (let i = 0; i < 5; i++) {
    const p = (await q.query(`SELECT id, status, merged_into_id FROM people WHERE id = $1`, [id])).rows[0];
    if (!p) return null;
    if (p.status !== 'merged') return id;
    if (!p.merged_into_id) return null;
    id = p.merged_into_id;
  }
  return null;
}

/** For each person id: the full names (normalised) of people merged into them. A parent in a file may still carry the old spelling. */
export async function mergedNames(q: Queryable, ids: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!ids.length) return out;
  const { rows } = await q.query(`SELECT survivor_id, loser_first_name, loser_last_name FROM people_merges WHERE status = 'merged' AND survivor_id = ANY($1::uuid[])`, [ids]);
  for (const r of rows) {
    if (!out.has(r.survivor_id)) out.set(r.survivor_id, new Set());
    out.get(r.survivor_id)!.add(norm(`${r.loser_first_name} ${r.loser_last_name}`));
  }
  return out;
}
