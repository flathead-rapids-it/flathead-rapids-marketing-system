// The import plan: what applying a file would do, worked out from the file and the database. READ ONLY.
//
// Preview shows this plan. Apply runs the same plan (apply.ts), so the two cannot disagree: apply never decides
// anything, it only carries out the ops in the plan, one chunk per transaction. A stopped apply is carried on by
// planning again: whatever already exists is skipped, so the new plan is what is left.
//
// Rules (data model v3, section 9):
//  - one row per person, relationships and links are columns on the person's row
//  - matching an existing person: UUID ref; else same address + same first and last name + compatible birth year;
//    else a "possible duplicate" a person must resolve. Never merged silently.
//  - additive only: nothing is ended, closed, removed, overwritten. Blank cells change nothing.
//  - a row with an error is not applied at all (no half rows). A row that points at such a row is an error too.
import crypto from 'node:crypto';
import type { Queryable } from '../db.js';
import { MAX_ADDRESSES_PER_PERSON } from '../tx.js';
import { planRoster } from './roster.js';
import { isUuid, type Issue, type ParsedRow } from './rows.js';
import { MAX_POSTAL_PER_PERSON, postalKey } from '../postal.js';

export interface PlanRowIn {
  row_no: number;
  line: number;
  ref: string;
  name: string;
  data: ParsedRow | null; // null: the line had errors (see errors)
  errors: Issue[];
  warnings: Issue[];
  decision: Decision | null;
  person_id: string | null; // set when apply created this row's person
}
export type Decision = { action: 'new' } | { action: 'merge'; person_id?: string; merge_row?: number };

export interface Candidate { kind: 'existing' | 'row'; person_id?: string; row_no?: number; ref?: string; name: string; birth_year: number | null; reason: 'same_address' | 'same_name' }
export interface PlanRow {
  row_no: number; line: number; ref: string; name: string;
  status: 'ok' | 'error' | 'duplicate' | 'blocked';
  errors: Issue[]; warnings: Issue[]; candidates: Candidate[];
  person: 'new' | 'existing' | null;
}

// A person in an op: an existing id, or `row:<n>` for a person this import creates (n = row number).
export interface Ops {
  people: { key: string; row_no: number; first_name: string; last_name: string; birth_year: number | null; is_player: boolean; gender: string | null }[];
  fills: { person_id: string; row_no: number; birth_year?: number; is_player?: true; gender?: string }[];
  cps: { norm: string; address: string; row_no: number }[];
  pcps: { person: string; norm: string; label: string; priority: number; is_primary: boolean; row_no: number }[];
  rels: { player: string; contact: string; relation: string; started_on: string; row_no: number }[];
  // Phone numbers (contact point channel sms) and postal addresses: club records, never used to send.
  phones: { person: string; norm: string; address: string; row_no: number }[];
  postals: { person: string; kind: string; line1: string; line2: string | null; city: string; region: string | null; postal_code: string | null; country: string; row_no: number }[];
  recs: { player: string; owner: string; norm: string; relation: string | null; started_on: string; row_no: number }[];
}

export const COUNT_KEYS = ['people_created', 'people_filled', 'addresses_created', 'address_links_created', 'relationships_created', 'recipient_links_created', 'phones_created', 'postal_addresses_created'] as const;
export type CountKey = (typeof COUNT_KEYS)[number];

export interface Plan {
  rows: PlanRow[];
  ops: Ops;
  counts: Record<CountKey, number> & {
    rows_total: number; rows_ok: number; rows_error: number; rows_possible_duplicate: number; rows_blocked: number;
    people_matched: number; shared_address_links: number; address_links_existing: number; relationships_existing: number; recipient_links_existing: number;
    warnings: number; roster_cells_ignored: number; suppressed_addresses: number;
  };
  players_without_address: { row_no: number; name: string }[];
  plan_hash: string;
}

interface PersonRec { id: string; first_name: string; last_name: string; birth_year: number | null; is_player: boolean; status: string; gender: string | null }
interface PcpRec { id: string; person_id: string; contact_point_id: string; removed_at: string | null; is_primary: boolean }
interface RelRec { id: string; player_id: string; contact_id: string; relation: string; ended_on: string | null }
interface RecRec { id: string; player_id: string; person_contact_point_id: string; relationship_id: string | null; ended_on: string | null }

export interface Lookup {
  people: Map<string, PersonRec>;
  byName: Map<string, PersonRec[]>; // lower "first last"
  cps: Map<string, string>; // address_norm -> contact point id
  pcpsByPerson: Map<string, PcpRec[]>;
  pcpsByCp: Map<string, PcpRec[]>;
  rels: Map<string, RelRec[]>; // player|contact|relation
  recsByPlayer: Map<string, RecRec[]>;
  phones: Map<string, Set<string>>; // person id -> E.164 numbers they have or had (a removed one is not added back)
  postals: Map<string, { open: Set<string>; count: number }>; // person id -> postalKey of open rows
}

const lc = (s: string) => s.trim().toLowerCase();
const nameKey = (f: string, l: string) => `${lc(f)} ${lc(l)}`;
const birthOk = (a: number | null, b: number | null) => a == null || b == null || a === b;
const matchable = (p: PersonRec) => p.status === 'active' || p.status === 'inactive';
const linkable = (p: PersonRec) => p.status !== 'merged' && p.status !== 'deceased';
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const isKey = (p: string) => p.startsWith('row:');

/** Reads what the plan needs, with a few bulk queries (not one per row). */
export async function loadLookup(q: Queryable, rows: PlanRowIn[]): Promise<Lookup> {
  const ids = new Set<string>();
  const names = new Set<string>();
  const norms = new Set<string>();
  for (const r of rows) {
    if (r.person_id) ids.add(r.person_id);
    const d = r.data;
    if (!d) continue;
    if (isUuid(d.ref)) ids.add(d.ref.toLowerCase());
    names.add(nameKey(d.first_name, d.last_name));
    for (const e of d.emails) norms.add(e.norm);
    for (const t of d.related_to) {
      if (isUuid(t.ref)) ids.add(t.ref.toLowerCase());
      else if (t.ref.includes('|')) names.add(lc(t.ref.split('|')[0]));
    }
    if (r.decision?.action === 'merge' && r.decision.person_id) ids.add(r.decision.person_id);
  }
  const people = new Map<string, PersonRec>();
  const byName = new Map<string, PersonRec[]>();
  const { rows: pr } = await q.query(
    `SELECT id, first_name, last_name, birth_year, is_player, status, gender FROM people
      WHERE id = ANY($1::uuid[]) OR lower(first_name || ' ' || last_name) = ANY($2::text[])`,
    [[...ids], [...names].map((n) => n.replace(/\s+/g, ' '))]
  );
  for (const p of pr) { people.set(p.id, p); push(byName, nameKey(p.first_name, p.last_name), p); }

  const cps = new Map<string, string>();
  const { rows: cr } = await q.query(`SELECT id, address_norm FROM contact_points WHERE channel = 'email' AND address_norm = ANY($1::text[])`, [[...norms]]);
  for (const c of cr) cps.set(c.address_norm, c.id);

  const pcpsByPerson = new Map<string, PcpRec[]>();
  const pcpsByCp = new Map<string, PcpRec[]>();
  const pids = [...people.keys()];
  const { rows: pcr } = await q.query(
    `SELECT p.id, p.person_id, p.contact_point_id, p.removed_at, p.is_primary FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id
      WHERE c.channel = 'email' AND (p.contact_point_id = ANY($1::uuid[]) OR p.person_id = ANY($2::uuid[]))`,
    [[...cps.values()], pids]
  );
  // Owners of a file address who are not in `people` yet: load them too, so a shared address is seen as shared.
  const more = [...new Set(pcr.map((x) => x.person_id).filter((id: string) => !people.has(id)))];
  if (more.length) {
    const { rows: mr } = await q.query(`SELECT id, first_name, last_name, birth_year, is_player, status, gender FROM people WHERE id = ANY($1::uuid[])`, [more]);
    for (const p of mr) { people.set(p.id, p); push(byName, nameKey(p.first_name, p.last_name), p); }
  }
  for (const x of pcr) { push(pcpsByPerson, x.person_id, x); push(pcpsByCp, x.contact_point_id, x); }

  const rels = new Map<string, RelRec[]>();
  const recsByPlayer = new Map<string, RecRec[]>();
  if (pids.length) {
    const { rows: rr } = await q.query(
      `SELECT id, player_id, contact_id, relation, to_char(ended_on, 'YYYY-MM-DD') AS ended_on FROM person_relationships WHERE player_id = ANY($1::uuid[]) OR contact_id = ANY($1::uuid[])`, [pids]);
    for (const x of rr) push(rels, `${x.player_id}|${x.contact_id}|${x.relation}`, x);
    const { rows: ur } = await q.query(
      `SELECT id, player_id, person_contact_point_id, relationship_id, to_char(ended_on, 'YYYY-MM-DD') AS ended_on FROM player_recipients WHERE player_id = ANY($1::uuid[])`, [pids]);
    for (const x of ur) push(recsByPlayer, x.player_id, x);
  }
  const phones = new Map<string, Set<string>>();
  const postals = new Map<string, { open: Set<string>; count: number }>();
  if (pids.length) {
    const { rows: ph } = await q.query(
      `SELECT p.person_id, c.address_norm FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE c.channel = 'sms' AND p.person_id = ANY($1::uuid[])`, [pids]);
    for (const x of ph) { const set = phones.get(x.person_id) ?? new Set<string>(); set.add(x.address_norm); phones.set(x.person_id, set); }
    const { rows: po } = await q.query(`SELECT person_id, kind, line1, line2, postal_code, country FROM person_postal_addresses WHERE removed_at IS NULL AND person_id = ANY($1::uuid[])`, [pids]);
    for (const x of po) { const e = postals.get(x.person_id) ?? { open: new Set<string>(), count: 0 }; e.open.add(postalKey(x.kind, x)); e.count++; postals.set(x.person_id, e); }
  }
  return { people, byName, cps, pcpsByPerson, pcpsByCp, rels, recsByPlayer, phones, postals };
}

interface Ident { pkey: string; isNew: boolean }

export function planImport(rows: PlanRowIn[], lk: Lookup, today: string): Plan {
  const out = new Map<number, PlanRow>();
  const ident = new Map<number, Ident>();
  const status = new Map<number, PlanRow['status']>();
  const deps = new Map<number, number[]>();
  const refToRow = new Map<string, number>();
  const inFileByName = new Map<string, number[]>();
  const byNo = new Map<number, PlanRowIn>();

  for (const r of rows) {
    byNo.set(r.row_no, r);
    out.set(r.row_no, { row_no: r.row_no, line: r.line, ref: r.ref, name: r.name, status: 'ok', errors: [...r.errors], warnings: [...r.warnings], candidates: [], person: null });
    if (!r.data) {
      status.set(r.row_no, 'error');
      if (r.ref && !refToRow.has(lc(r.ref))) refToRow.set(lc(r.ref), r.row_no); // so a row that points at it says why it fails
      continue;
    }
    status.set(r.row_no, 'ok');
    if (!isUuid(r.data.ref)) {
      const k = lc(r.data.ref);
      if (refToRow.has(k)) {
        out.get(r.row_no)!.errors.push({ code: 'DUPLICATE_REF', message: `ref ${r.data.ref} is already used on row ${refToRow.get(k)}`, field: 'ref' });
        status.set(r.row_no, 'error');
      } else refToRow.set(k, r.row_no);
    }
  }
  const addErr = (n: number, i: Issue) => { out.get(n)!.errors.push(i); status.set(n, 'error'); };

  // ---- 1. Who is each row? (existing person, new person, or a possible duplicate to resolve)
  for (const r of rows) {
    const n = r.row_no;
    const d = r.data;
    if (!d || status.get(n) === 'error') continue;
    const row = out.get(n)!;
    const setExisting = (p: PersonRec) => { ident.set(n, { pkey: p.id, isNew: false }); row.person = 'existing'; };
    const setNew = () => { ident.set(n, { pkey: `row:${n}`, isNew: true }); row.person = 'new'; };

    if (r.person_id && lk.people.get(r.person_id)) { setExisting(lk.people.get(r.person_id)!); continue; }
    if (isUuid(d.ref)) {
      const p = lk.people.get(d.ref.toLowerCase());
      if (!p) addErr(n, { code: 'UNKNOWN_PERSON_REF', message: `ref ${d.ref} is not a person in the database`, field: 'ref' });
      else if (!linkable(p)) addErr(n, { code: 'PERSON_NOT_USABLE', message: `ref ${d.ref} is ${p.status}`, field: 'ref' });
      else setExisting(p);
      continue;
    }
    // A saved answer to "possible duplicate"
    const dec = r.decision;
    if (dec?.action === 'new') { setNew(); push(inFileByName, nameKey(d.first_name, d.last_name), n); continue; }
    if (dec?.action === 'merge' && dec.person_id) {
      const p = lk.people.get(dec.person_id);
      if (p && linkable(p)) { setExisting(p); continue; }
    }
    if (dec?.action === 'merge' && dec.merge_row !== undefined && dec.merge_row < n && ident.has(dec.merge_row)) {
      ident.set(n, { ...ident.get(dec.merge_row)! });
      row.person = ident.get(n)!.isNew ? 'new' : 'existing';
      deps.set(n, [dec.merge_row]);
      continue;
    }

    // Candidates
    const nk = nameKey(d.first_name, d.last_name);
    const viaAddress = new Map<string, PersonRec>();
    for (const e of d.emails) {
      const cpId = lk.cps.get(e.norm);
      if (!cpId) continue;
      for (const x of lk.pcpsByCp.get(cpId) ?? []) {
        const p = lk.people.get(x.person_id);
        if (!x.removed_at && p && matchable(p) && nameKey(p.first_name, p.last_name) === nk && birthOk(p.birth_year, d.birth_year)) viaAddress.set(p.id, p);
      }
    }
    const viaName = (lk.byName.get(nk) ?? []).filter((p) => matchable(p) && birthOk(p.birth_year, d.birth_year));
    const rowCands = (inFileByName.get(nk) ?? []).filter((m) => birthOk(byNo.get(m)!.data!.birth_year, d.birth_year));
    const cands: Candidate[] = [];
    const rowTargets = new Set(rowCands.map((m) => ident.get(m)!.pkey));
    for (const p of viaName) {
      if (rowTargets.has(p.id)) continue; // already shown as the earlier row that matched it
      cands.push({ kind: 'existing', person_id: p.id, name: `${p.first_name} ${p.last_name}`, birth_year: p.birth_year, reason: viaAddress.has(p.id) ? 'same_address' : 'same_name' });
    }
    for (const m of rowCands) {
      const md = byNo.get(m)!.data!;
      cands.push({ kind: 'row', row_no: m, ref: md.ref, name: `${md.first_name} ${md.last_name}`, birth_year: md.birth_year, reason: 'same_name' });
    }
    if (!rowCands.length && viaAddress.size === 1) { setExisting([...viaAddress.values()][0]); }
    else if (!cands.length) setNew();
    else { status.set(n, 'duplicate'); row.candidates = cands; row.warnings.push({ code: 'POSSIBLE_DUPLICATE', message: 'This may be a person who is already known. Choose: same person, or a new person.' }); continue; }
    push(inFileByName, nk, n);
  }

  // ---- 2. Who is each related_to token? Who is a player? Settle errors until nothing changes (an error in a row
  //         that others point at passes on to them).
  type Target = { n?: number; pkey?: string; error?: Issue };
  const targetOf = (tok: { ref: string; relation: string }): Target => {
    const rr = refToRow.get(lc(tok.ref));
    if (rr !== undefined) return { n: rr, pkey: ident.get(rr)?.pkey };
    if (isUuid(tok.ref)) {
      const p = lk.people.get(tok.ref.toLowerCase());
      return p && linkable(p) ? { pkey: p.id } : { error: { code: 'UNKNOWN_PLAYER', message: `related_to ${tok.ref} is not a person in the database`, field: 'related_to' } };
    }
    if (tok.ref.includes('|')) {
      const [nm, yr] = tok.ref.split('|');
      const hits = (lk.byName.get(lc(nm).replace(/\s+/g, ' ')) ?? []).filter((p) => matchable(p) && String(p.birth_year) === yr.trim());
      if (hits.length === 1) return { pkey: hits[0].id };
      return { error: { code: hits.length ? 'AMBIGUOUS_PLAYER' : 'UNKNOWN_PLAYER', message: `related_to "${tok.ref}" matches ${hits.length} people in the database. Use their id (UUID) instead.`, field: 'related_to' } };
    }
    return { error: { code: 'UNKNOWN_REF', message: `related_to ${tok.ref} is not a ref in this file`, field: 'related_to' } };
  };
  const playerKeys = (): Set<string> => {
    const s = new Set<string>();
    for (const r of rows) {
      const id = ident.get(r.row_no);
      if (!id || status.get(r.row_no) === 'error' || status.get(r.row_no) === 'duplicate') continue;
      if (r.data!.is_player || (!id.isNew && lk.people.get(id.pkey)?.is_player)) s.add(id.pkey);
    }
    return s;
  };
  const issuesByRow = new Map<number, Issue[]>();
  for (let guard = 0; guard < 50; guard++) {
    let changed = false;
    const players = playerKeys();
    for (const r of rows) {
      const n = r.row_no;
      const cur = status.get(n)!;
      if (!r.data || cur === 'error' || cur === 'duplicate') continue;
      const mine = ident.get(n)!;
      const errs: Issue[] = [];
      let next: PlanRow['status'] = 'ok';
      const dependOn = (m: number | undefined) => {
        if (m === undefined) return;
        const s = status.get(m);
        if (s === 'error') { errs.push({ code: 'REF_ROW_HAS_ERRORS', message: `This row points at row ${m}, which has errors`, field: 'related_to' }); }
        else if (s === 'duplicate' || s === 'blocked') next = next === 'ok' ? 'blocked' : next;
      };
      for (const m of deps.get(n) ?? []) dependOn(m);
      for (const tok of r.data.related_to) {
        const t = targetOf(tok);
        if (t.error) { errs.push(t.error); continue; }
        if (t.n !== undefined) {
          if (t.n === n) { errs.push({ code: 'SELF_RELATION', message: 'A person cannot be related to themselves', field: 'related_to' }); continue; }
          dependOn(t.n);
          if (!t.pkey) continue;
        }
        if (t.pkey === mine.pkey) { errs.push({ code: 'SELF_RELATION', message: `related_to ${tok.ref} is the same person as this row`, field: 'related_to' }); continue; }
        if (t.pkey && !players.has(t.pkey) && !lk.people.get(t.pkey)?.is_player) {
          errs.push({ code: 'NOT_A_PLAYER', message: `related_to ${tok.ref} is not a player (set is_player to y on their row)`, field: 'related_to' });
        }
      }
      if (r.data.self_mail && !players.has(mine.pkey)) errs.push({ code: 'SELF_MAIL_NOT_PLAYER', message: 'self_mail is y but this person is not a player (set is_player to y)', field: 'self_mail' });
      if (errs.length) next = 'error';
      issuesByRow.set(n, errs);
      if (next !== cur) { status.set(n, next); changed = true; }
    }
    if (!changed) break;
  }
  for (const [n, errs] of issuesByRow) {
    const row = out.get(n)!;
    for (const e of errs) if (!row.errors.some((x) => x.code === e.code && x.message === e.message)) row.errors.push(e);
  }
  for (const r of rows) {
    const row = out.get(r.row_no)!;
    row.status = status.get(r.row_no)!;
    if (row.status === 'blocked') row.warnings.push({ code: 'BLOCKED_BY_DUPLICATE', message: 'Waiting: this row depends on a possible duplicate that nobody has resolved yet' });
    if (row.status === 'error' || row.status === 'duplicate' || row.status === 'blocked') row.person = row.status === 'duplicate' ? null : row.person;
  }

  // ---- 3. Ops for the rows that are ok
  const ops: Ops = { people: [], fills: [], cps: [], pcps: [], rels: [], phones: [], postals: [], recs: [] };
  const state = new Map<string, { birth_year: number | null; is_player: boolean; gender: string | null }>();
  const createOp = new Map<string, Ops['people'][number]>();
  const fillOp = new Map<string, Ops['fills'][number]>();
  const plannedCp = new Set<string>();
  const plannedPcp = new Set<string>(); // pkey|norm
  const plannedPhone = new Set<string>();
  const plannedPostal = new Set<string>();
  const plannedPostalCount = new Map<string, number>();
  const activeCount = new Map<string, number>();
  const hasPrimary = new Set<string>();
  const cpOwners = new Map<string, Set<string>>(); // norm -> pkeys that get it in this plan
  const plannedRel = new Set<string>();
  const plannedRec = new Set<string>();
  const reachable = new Set<string>(); // player pkeys with at least one open or planned link
  const playerRows: { n: number; pkey: string; name: string }[] = [];
  const counts: Plan['counts'] = {
    people_created: 0, people_filled: 0, addresses_created: 0, address_links_created: 0, relationships_created: 0, recipient_links_created: 0, phones_created: 0, postal_addresses_created: 0,
    rows_total: rows.length, rows_ok: 0, rows_error: 0, rows_possible_duplicate: 0, rows_blocked: 0, people_matched: 0, shared_address_links: 0,
    address_links_existing: 0, relationships_existing: 0, recipient_links_existing: 0, warnings: 0, roster_cells_ignored: 0, suppressed_addresses: 0,
  };
  const warn = (n: number, w: Issue) => out.get(n)!.warnings.push(w);
  const personRec = (pkey: string) => (isKey(pkey) ? undefined : lk.people.get(pkey));
  const activePcps = (pid: string) => (lk.pcpsByPerson.get(pid) ?? []).filter((x) => !x.removed_at);
  const cpIdOf = (norm: string) => lk.cps.get(norm);

  const okRows = rows.filter((r) => status.get(r.row_no) === 'ok');
  for (const r of okRows) {
    const n = r.row_no;
    const d = r.data!;
    const { pkey, isNew } = ident.get(n)!;

    // person
    if (isNew) {
      if (!createOp.has(pkey)) {
        const op = { key: pkey, row_no: n, first_name: d.first_name, last_name: d.last_name, birth_year: d.birth_year, is_player: d.is_player, gender: d.gender };
        createOp.set(pkey, op); ops.people.push(op); counts.people_created++;
        state.set(pkey, { birth_year: d.birth_year, is_player: d.is_player, gender: d.gender });
      } else {
        const op = createOp.get(pkey)!; const st = state.get(pkey)!;
        if (st.birth_year == null && d.birth_year != null) { op.birth_year = d.birth_year; st.birth_year = d.birth_year; }
        if (!st.is_player && d.is_player) { op.is_player = true; st.is_player = true; }
        if (st.gender == null && d.gender != null) { op.gender = d.gender; st.gender = d.gender; }
      }
    } else {
      counts.people_matched++;
      const p = lk.people.get(pkey)!;
      const st = state.get(pkey) ?? { birth_year: p.birth_year, is_player: p.is_player, gender: p.gender };
      state.set(pkey, st);
      const f: Ops['fills'][number] = fillOp.get(pkey) ?? { person_id: pkey, row_no: n };
      let did = false;
      if (st.birth_year == null && d.birth_year != null) { f.birth_year = d.birth_year; st.birth_year = d.birth_year; did = true; }
      if (!st.is_player && d.is_player) { f.is_player = true; st.is_player = true; did = true; }
      if (st.gender == null && d.gender != null) { f.gender = d.gender; st.gender = d.gender; did = true; }
      if (did && !fillOp.has(pkey)) { fillOp.set(pkey, f); ops.fills.push(f); counts.people_filled++; }
    }
    if (d.is_player || state.get(pkey)?.is_player) playerRows.push({ n, pkey, name: out.get(n)!.name });

    // addresses
    const mine: { norm: string; usable: boolean }[] = [];
    const existingActive = isNew ? [] : activePcps(pkey);
    if (!activeCount.has(pkey)) activeCount.set(pkey, existingActive.length);
    if (existingActive.some((x) => x.is_primary)) hasPrimary.add(pkey);
    d.emails.forEach((e, idx) => {
      const cpId = cpIdOf(e.norm);
      const ex = !isNew && cpId ? (lk.pcpsByPerson.get(pkey) ?? []).find((x) => x.contact_point_id === cpId) : undefined;
      if (ex && ex.removed_at) { warn(n, { code: 'ADDRESS_REMOVED_SKIP', message: `${e.norm} was removed from this person earlier and is not added back`, field: `email${idx + 1}` }); mine.push({ norm: e.norm, usable: false }); return; }
      if (ex || plannedPcp.has(`${pkey}|${e.norm}`)) { if (ex) counts.address_links_existing++; mine.push({ norm: e.norm, usable: true }); return; }
      if ((activeCount.get(pkey) ?? 0) >= MAX_ADDRESSES_PER_PERSON) { warn(n, { code: 'ADDRESS_LIMIT', message: `${e.norm} not added: a person can have ${MAX_ADDRESSES_PER_PERSON} addresses at most`, field: `email${idx + 1}` }); mine.push({ norm: e.norm, usable: false }); return; }
      if (!cpId && !plannedCp.has(e.norm)) { plannedCp.add(e.norm); ops.cps.push({ norm: e.norm, address: e.address, row_no: n }); counts.addresses_created++; }
      const owners = cpOwners.get(e.norm) ?? new Set<string>();
      const otherActive = cpId ? (lk.pcpsByCp.get(cpId) ?? []).some((x) => !x.removed_at && x.person_id !== pkey) : false;
      if (otherActive || [...owners].some((o) => o !== pkey)) counts.shared_address_links++;
      owners.add(pkey); cpOwners.set(e.norm, owners);
      const primary = !hasPrimary.has(pkey);
      if (primary) hasPrimary.add(pkey);
      ops.pcps.push({ person: pkey, norm: e.norm, label: e.label, priority: 100 + idx, is_primary: primary, row_no: n });
      plannedPcp.add(`${pkey}|${e.norm}`);
      activeCount.set(pkey, (activeCount.get(pkey) ?? 0) + 1);
      counts.address_links_created++;
      mine.push({ norm: e.norm, usable: true });
    });

    // links: recipient rows for one (player, address, relation)
    const startedOn = d.relation_start ?? today;
    const link = (player: string, norm: string, relation: string | null) => {
      const pcpExisting = isKey(pkey) ? undefined : (lk.pcpsByPerson.get(pkey) ?? []).find((x) => x.contact_point_id === cpIdOf(norm));
      const k = `${player}|${pkey}|${norm}|${relation ?? 'self'}`;
      if (plannedRec.has(k)) return;
      if (!isKey(player) && pcpExisting) {
        const relId = relation ? (lk.rels.get(`${player}|${pkey}|${relation}`) ?? []).find((x) => !x.ended_on)?.id ?? null : null;
        const have = (lk.recsByPlayer.get(player) ?? []).filter((x) => x.person_contact_point_id === pcpExisting.id && (relation ? x.relationship_id === relId && relId !== null : x.relationship_id === null));
        if (have.some((x) => !x.ended_on)) { counts.recipient_links_existing++; reachable.add(player); return; }
        if (have.length) { warn(n, { code: 'LINK_ENDED_SKIP', message: `The mail link ${norm} for this player was ended by staff and is not made again` }); return; }
      }
      plannedRec.add(k);
      ops.recs.push({ player, owner: pkey, norm, relation, started_on: startedOn, row_no: n });
      counts.recipient_links_created++;
      reachable.add(player);
    };

    for (const tok of d.related_to) {
      const rr = refToRow.get(lc(tok.ref));
      const player = rr !== undefined ? ident.get(rr)!.pkey : isUuid(tok.ref) ? tok.ref.toLowerCase() : targetOf(tok).pkey!;
      const rk = `${player}|${pkey}|${tok.relation}`;
      let makeRecs = true;
      const exRels = isKey(player) || isKey(pkey) ? [] : lk.rels.get(rk) ?? [];
      if (exRels.some((x) => !x.ended_on)) { counts.relationships_existing++; }
      else if (exRels.length) { warn(n, { code: 'RELATIONSHIP_ENDED_SKIP', message: `The ${tok.relation} link to ${tok.ref} was ended earlier and is not made again` }); makeRecs = false; }
      else if (!plannedRel.has(rk)) {
        plannedRel.add(rk);
        ops.rels.push({ player, contact: pkey, relation: tok.relation, started_on: startedOn, row_no: n });
        counts.relationships_created++;
      }
      if (makeRecs && d.mail_about === 'all') for (const a of mine) if (a.usable) link(player, a.norm, tok.relation);
    }
    if (d.self_mail) for (const a of mine) if (a.usable) link(pkey, a.norm, null);

    // columns that are read and not applied yet
    const rn = planRoster(d);
    if (rn) { warn(n, rn); counts.roster_cells_ignored++; }

    // phone numbers and the postal address: additive, nothing closed. A number the person had and lost is not added back.
    for (const norm of d.phones) {
      const had = !isNew && (lk.phones.get(pkey) ?? new Set()).has(norm);
      const key = `${pkey}|${norm}`;
      if (had || plannedPhone.has(key)) continue;
      plannedPhone.add(key);
      ops.phones.push({ person: pkey, norm, address: norm, row_no: n });
      counts.phones_created++;
    }
    if (d.address) {
      const k = postalKey(d.address.kind, d.address);
      const have = isNew ? undefined : lk.postals.get(pkey);
      const nOpen = (have?.count ?? 0) + (plannedPostalCount.get(pkey) ?? 0);
      if (have?.open.has(k) || plannedPostal.has(`${pkey}|${k}`)) { /* already there */ }
      else if (nOpen >= MAX_POSTAL_PER_PERSON) warn(n, { code: 'POSTAL_LIMIT', message: `Address not added: a person can have ${MAX_POSTAL_PER_PERSON} postal addresses at most`, field: 'address_line1' });
      else {
        plannedPostal.add(`${pkey}|${k}`);
        plannedPostalCount.set(pkey, (plannedPostalCount.get(pkey) ?? 0) + 1);
        ops.postals.push({ person: pkey, ...d.address, row_no: n });
        counts.postal_addresses_created++;
      }
    }
  }

  // players that no mail would reach. Their existing links count too.
  const seenPlayers = new Set<string>();
  const players_without_address: Plan['players_without_address'] = [];
  for (const p of playerRows) {
    if (seenPlayers.has(p.pkey)) continue;
    seenPlayers.add(p.pkey);
    const has = reachable.has(p.pkey) || (!isKey(p.pkey) && (lk.recsByPlayer.get(p.pkey) ?? []).some((x) => !x.ended_on));
    if (!has) players_without_address.push({ row_no: p.n, name: p.name });
  }

  const outRows = rows.map((r) => out.get(r.row_no)!);
  for (const r of outRows) {
    if (r.status === 'ok') counts.rows_ok++;
    else if (r.status === 'error') counts.rows_error++;
    else if (r.status === 'duplicate') counts.rows_possible_duplicate++;
    else counts.rows_blocked++;
    counts.warnings += r.warnings.length;
  }
  const plan_hash = crypto.createHash('sha256').update(JSON.stringify(ops)).digest('hex');
  return { rows: outRows, ops, counts, players_without_address, plan_hash };
}
