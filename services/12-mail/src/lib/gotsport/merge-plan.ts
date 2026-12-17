// Merging two people: the PLAN. Pure code: it reads two snapshots (everything that points at the survivor S and the loser L)
// and returns the list of row changes ("ops") plus the reasons a merge is not allowed. Nothing here touches the database,
// so the confirm step (what will move) and the real merge (merge.ts) run the very same plan.
//
// Rules (nothing is deleted, nothing is lost):
//  - Person fields: the survivor's value stays. A blank survivor field is filled from the loser. For name, gender and birth date
//    that differ, the person chooses per field ('survivor' = keep, 'other' = take the loser's); the default is the survivor's.
//    The name that is not kept goes into `aka`.
//  - Email and phone links move to the survivor. The same address on both: the loser's link is closed (data_fix) and the
//    survivor's stays (reopened if it was closed). Opt-outs and suppressions belong to the ADDRESS (mail_suppressions), which is
//    never touched, so no suppression can be lost.
//  - Postal addresses move, a duplicate (same line, postal code) is closed. Closed rows stay with the loser as history.
//  - Relationships (player <-> parent / guardian) move to the survivor. If the survivor already has the same open link, the
//    loser's is closed and recipient links are re-pointed to the survivor's. A link between the two people themselves would become
//    a person linked to themselves: an OPEN one blocks the merge (OWN_PARENT), an ended one stays with the loser as history.
//  - Recipient links, roster memberships (history kept), group memberships, GotSport ids, import row links move.
//  - The loser becomes status 'merged', merged_into_id = survivor. The suggestion closes as 'merged'.
import { MAX_ADDRESSES_PER_PERSON, MAX_PHONES_PER_PERSON } from '../tx.js';
import { MAX_POSTAL_PER_PERSON, postalKey } from '../postal.js';
import { norm } from './parse.js';

export const MAX_MERGE_OPS = 500; // keeps one merge far below the 3,000 row writes of a DSQL transaction
export const CHOICE_FIELDS = ['first_name', 'last_name', 'gender', 'birth_date'] as const;
export type ChoiceField = (typeof CHOICE_FIELDS)[number];
export type Choices = Partial<Record<ChoiceField, 'survivor' | 'other'>>;
export const NOW = '$NOW'; // replaced by the time of the merge when it is applied

export interface Op { table: string; id: string; kind: string; set: Record<string, unknown>; before: Record<string, unknown>; label?: string }
export interface Blocker { code: string; message: string }
export interface FieldPlan { field: string; survivor: unknown; other: unknown; result: unknown; how: 'same' | 'kept' | 'filled' | 'chosen_other' | 'conflict_kept' }
export interface Side {
  person: any; pcps: any[]; postal: any[]; rels: any[]; recipients: any[]; roster: any[]; gsIds: any[]; importRows: any[]; groups: any[]; suggestions: any[]; priorMerges: any[];
  suppressed: Set<string>; // `${channel}|${address_norm}` that have a suppression row
}
export interface Plan {
  blockers: Blocker[];
  fields: FieldPlan[];
  ops: Op[];
  counts: Record<string, number>;
  lines: { kind: string; action: string; label: string }[];
}

const blank = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '');
const same = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? norm(a) === norm(b) : a === b);
const pick = (row: any, cols: string[]) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null]));
const display = (p: any) => `${p.first_name} ${p.last_name}`.trim();

export function planMerge(S: Side, L: Side, choices: Choices, today: string, actor: string): Plan {
  const s = S.person, l = L.person;
  const blockers: Blocker[] = [];
  const ops: Op[] = [];
  const counts: Record<string, number> = {};
  const lines: Plan['lines'] = [];
  const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
  const note = (kind: string, action: string, label: string) => lines.push({ kind, action, label });
  const op = (table: string, row: any, kind: string, set: Record<string, unknown>, label?: string) => {
    ops.push({ table, id: row.id, kind, set, before: pick(row, Object.keys(set)), label });
  };

  if (s.id === l.id) blockers.push({ code: 'SAME_PERSON', message: 'A person cannot be merged into themselves.' });
  if (s.status === 'merged' || l.status === 'merged') blockers.push({ code: 'ALREADY_MERGED', message: 'One of the two people is already merged into someone else.' });
  const direct = (r: any) => (r.player_id === s.id && r.contact_id === l.id) || (r.player_id === l.id && r.contact_id === s.id);
  if (S.rels.some((r) => direct(r) && !r.ended_on)) {
    blockers.push({ code: 'OWN_PARENT', message: 'One of them is linked to the other as a parent, guardian or relative. Merging would make a person their own relative. Keep them separate.' });
  }

  // ---- person fields -----------------------------------------------------------------------------------------------
  const fields: FieldPlan[] = [];
  const result: Record<string, any> = {};
  for (const f of CHOICE_FIELDS) {
    const sv = s[f] ?? null, lv = l[f] ?? null;
    let how: FieldPlan['how'] = 'same', r = sv;
    if (blank(sv) && !blank(lv)) { how = 'filled'; r = lv; }
    else if (!blank(lv) && !same(sv, lv)) {
      if (choices[f] === 'other') { how = 'chosen_other'; r = lv; } else how = choices[f] === 'survivor' ? 'kept' : 'conflict_kept';
    }
    fields.push({ field: f, survivor: sv, other: lv, result: r, how });
    result[f] = r;
  }
  const personSet: Record<string, unknown> = {};
  for (const f of CHOICE_FIELDS) if ((s[f] ?? null) !== (result[f] ?? null)) personSet[f] = result[f];
  const birthYear = result.birth_date ? Number(String(result.birth_date).slice(0, 4)) : (s.birth_year ?? l.birth_year ?? null);
  if (birthYear !== (s.birth_year ?? null)) personSet.birth_year = birthYear;
  if (!s.is_player && l.is_player) personSet.is_player = true;
  const notes = blank(s.notes) ? (l.notes ?? null) : (blank(l.notes) || s.notes === l.notes ? s.notes : `${s.notes}\n\n(from the merged record) ${l.notes}`);
  if ((notes ?? null) !== (s.notes ?? null)) personSet.notes = notes;
  const finalName = `${result.first_name} ${result.last_name}`;
  const aka: string[] = [...(Array.isArray(s.aka) ? s.aka : [])];
  for (const n of [...(Array.isArray(l.aka) ? l.aka : []), display(l), display(s)]) {
    if (norm(n) !== norm(finalName) && !aka.some((a) => norm(a) === norm(n))) aka.push(n);
  }
  if (JSON.stringify(aka) !== JSON.stringify(s.aka ?? [])) personSet.aka = aka;
  bump('fields_changed', Object.keys(personSet).length);

  // ---- contact links (email, phone) --------------------------------------------------------------------------------
  const pcpMap = new Map<string, string>(); // loser link id -> link id that now stands for it
  const sByCp = new Map(S.pcps.map((p) => [p.contact_point_id, p]));
  let sHasPrimary = S.pcps.some((p) => p.is_primary && !p.removed_at);
  const loserActive = L.pcps.filter((p) => !p.removed_at).sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
  const addrLabel = (p: any) => `${p.channel === 'sms' ? 'phone' : 'email'} ${p.address}${S.suppressed.has(`${p.channel}|${p.address_norm}`) || L.suppressed.has(`${p.channel}|${p.address_norm}`) ? ' (opted out, stays opted out)' : ''}`;
  const activeAfter = { email: S.pcps.filter((p) => !p.removed_at && p.channel === 'email').length, sms: S.pcps.filter((p) => !p.removed_at && p.channel === 'sms').length };
  for (const lp of loserActive) {
    const sp = sByCp.get(lp.contact_point_id);
    if (!sp) {
      const demote = lp.is_primary && sHasPrimary;
      if (lp.is_primary && !sHasPrimary) sHasPrimary = true;
      op('person_contact_points', lp, 'contact_moved', demote ? { person_id: s.id, is_primary: false } : { person_id: s.id }, addrLabel(lp));
      pcpMap.set(lp.id, lp.id);
      activeAfter[lp.channel === 'sms' ? 'sms' : 'email']++;
      bump(lp.channel === 'sms' ? 'phones_moved' : 'emails_moved');
      note(lp.channel === 'sms' ? 'phone' : 'email', 'move', addrLabel(lp));
    } else {
      if (sp.removed_at) {
        op('person_contact_points', sp, 'contact_reopened', { removed_at: null, removed_by: null, removed_reason: null }, addrLabel(lp));
        activeAfter[lp.channel === 'sms' ? 'sms' : 'email']++;
      }
      op('person_contact_points', lp, 'contact_duplicate_closed', { removed_at: NOW, removed_by: actor, removed_reason: 'data_fix', is_primary: false }, addrLabel(lp));
      pcpMap.set(lp.id, sp.id);
      bump(lp.channel === 'sms' ? 'phones_duplicate' : 'emails_duplicate');
      note(lp.channel === 'sms' ? 'phone' : 'email', sp.removed_at ? 'reopen' : 'already_there', addrLabel(lp));
    }
  }
  if (activeAfter.email > MAX_ADDRESSES_PER_PERSON) blockers.push({ code: 'TOO_MANY_CONTACTS', message: `The survivor would have ${activeAfter.email} email addresses (the limit is ${MAX_ADDRESSES_PER_PERSON}). Remove some first.` });
  if (activeAfter.sms > MAX_PHONES_PER_PERSON) blockers.push({ code: 'TOO_MANY_CONTACTS', message: `The survivor would have ${activeAfter.sms} phone numbers (the limit is ${MAX_PHONES_PER_PERSON}). Remove some first.` });

  // ---- postal addresses --------------------------------------------------------------------------------------------
  const sKeys = new Set(S.postal.filter((a) => !a.removed_at).map((a) => postalKey(a.kind, a)));
  let postalAfter = sKeys.size;
  for (const la of L.postal.filter((a) => !a.removed_at)) {
    const label = `${la.line1}, ${la.city}`;
    if (sKeys.has(postalKey(la.kind, la))) {
      op('person_postal_addresses', la, 'postal_duplicate_closed', { removed_at: NOW, removed_by: actor, removed_reason: 'data_fix' }, label);
      bump('postal_duplicate'); note('address', 'already_there', label);
    } else {
      op('person_postal_addresses', la, 'postal_moved', { person_id: s.id }, label);
      sKeys.add(postalKey(la.kind, la)); postalAfter++;
      bump('postal_moved'); note('address', 'move', label);
    }
  }
  if (postalAfter > MAX_POSTAL_PER_PERSON) blockers.push({ code: 'TOO_MANY_CONTACTS', message: `The survivor would have ${postalAfter} postal addresses (the limit is ${MAX_POSTAL_PER_PERSON}). Close some first.` });

  // ---- relationships -----------------------------------------------------------------------------------------------
  const relMap = new Map<string, string>(); // loser-side relationship id -> id that now stands for it
  const keptRels = new Set<string>(); // relationship ids that now belong to the survivor's side
  const world = S.rels.map((r) => ({ ...r })); // the survivor's side as it will be, grows as rows move
  for (const r of L.rels.filter((x) => !direct(x))) {
    const player = r.player_id === l.id ? s.id : r.player_id;
    const contact = r.contact_id === l.id ? s.id : r.contact_id;
    const eqs = world.filter((w) => w.player_id === player && w.contact_id === contact && w.relation === r.relation);
    const eqOpen = eqs.find((w) => !w.ended_on);
    const clash = eqs.find((w) => w.started_on === r.started_on); // same unique key
    const who = r.player_id === l.id ? `parent link to ${r.contact_id}` : `child link to ${r.player_id}`;
    const closeIt = () => op('person_relationships', r, 'relationship_duplicate_closed', { ended_on: r.started_on > today ? r.started_on : today, end_reason: 'data_fix', ended_by: actor, ended_at: NOW });
    if (eqOpen) {
      if (!r.ended_on) { closeIt(); relMap.set(r.id, eqOpen.id); bump('relationships_duplicate'); note('relationship', 'already_there', r.relation); }
      continue; // an ended duplicate stays with the loser as history
    }
    if (clash) {
      if (!r.ended_on) {
        op('person_relationships', clash, 'relationship_reopened', { ended_on: null, end_reason: null, ended_by: null, ended_at: null });
        closeIt(); relMap.set(r.id, clash.id); bump('relationships_duplicate'); note('relationship', 'reopen', r.relation);
      }
      continue;
    }
    op('person_relationships', r, 'relationship_moved', { player_id: player, contact_id: contact }, who);
    world.push({ ...r, player_id: player, contact_id: contact });
    keptRels.add(r.id);
    bump('relationships_moved'); note('relationship', 'move', `${r.relation}${r.ended_on ? ' (ended)' : ''}`);
  }
  const relTarget = (id: string | null): string | null | undefined => (id == null ? null : keptRels.has(id) ? id : relMap.get(id)); // undefined: stays on the loser

  // ---- recipient links (who gets mail about whom) ------------------------------------------------------------------
  const recWorld = S.recipients.map((r) => ({ ...r }));
  for (const rr of L.recipients) {
    const player = rr.player_id === l.id ? s.id : rr.player_id;
    const pcp = pcpMap.get(rr.person_contact_point_id) ?? (L.pcps.some((p) => p.id === rr.person_contact_point_id) ? undefined : rr.person_contact_point_id);
    const rel = relTarget(rr.relationship_id) ?? (rr.relationship_id == null ? null : undefined);
    if (pcp === undefined || rel === undefined) continue; // its address or relationship stays with the loser: so does this row
    if (player === rr.player_id && pcp === rr.person_contact_point_id && rel === rr.relationship_id) continue;
    const eqs = recWorld.filter((w) => w.player_id === player && w.person_contact_point_id === pcp && (w.relationship_id ?? null) === rel);
    const clash = eqs.find((w) => w.started_on === rr.started_on);
    if (eqs.some((w) => !w.ended_on) || clash) {
      if (!rr.ended_on) {
        op('player_recipients', rr, 'recipient_duplicate_closed', { ended_on: rr.started_on > today ? rr.started_on : today, ended_by: actor, ended_at: NOW });
        bump('recipients_duplicate'); note('mail link', 'already_there', 'mail goes to the same address already');
      }
      continue;
    }
    op('player_recipients', rr, 'recipient_moved', { player_id: player, person_contact_point_id: pcp, relationship_id: rel });
    recWorld.push({ ...rr, player_id: player, person_contact_point_id: pcp, relationship_id: rel });
    bump('recipients_moved'); note('mail link', 'move', rr.ended_on ? 'ended' : 'open');
  }

  // ---- roster ------------------------------------------------------------------------------------------------------
  const rosterWorld = S.roster.map((r) => ({ ...r }));
  for (const m of L.roster) {
    const eqs = rosterWorld.filter((w) => w.team_id === m.team_id && w.role === m.role);
    const clash = eqs.some((w) => w.started_on === m.started_on);
    if (clash || (!m.ended_on && eqs.some((w) => !w.ended_on))) {
      if (!m.ended_on) {
        op('roster_memberships', m, 'roster_duplicate_closed', { ended_on: m.started_on > today ? m.started_on : today, ended_by: actor, ended_at: NOW });
        bump('roster_duplicate'); note('team', 'already_there', m.role);
      }
      continue;
    }
    op('roster_memberships', m, 'roster_moved', { person_id: s.id }, m.role);
    rosterWorld.push({ ...m, person_id: s.id });
    bump('roster_moved'); note('team', 'move', `${m.role}${m.ended_on ? ' (ended)' : ''}`);
  }

  // ---- GotSport ids, import rows, groups ---------------------------------------------------------------------------
  for (const g of L.gsIds) { op('gs_person_ids', g, 'gotsport_id_moved', { person_id: s.id }, `${g.kind} ${g.ext_id}`); bump('gotsport_ids_moved'); note('GotSport id', 'move', `${g.kind} ${g.ext_id}`); }
  for (const r of L.importRows) op('gs_import_rows', r, 'import_row_moved', { person_id: s.id });
  if (L.importRows.length) { bump('import_rows_moved', L.importRows.length); note('import rows', 'move', `${L.importRows.length}`); }
  const sGroups = new Set(S.groups.map((g) => g.group_id));
  for (const g of L.groups) if (!sGroups.has(g.group_id)) { op('mail_group_members', g, 'group_moved', { person_id: s.id }); bump('groups_moved'); note('group', 'move', g.group_id); }

  // ---- other open suggestions, earlier merges into the loser -------------------------------------------------------
  for (const sg of L.suggestions) {
    const other = sg.person_a === l.id ? sg.person_b : sg.person_a;
    if (other === s.id) op('gs_dup_suggestions', sg, 'suggestion_closed', { status: 'merged', decided_by: actor, decided_at: NOW });
    else op('gs_dup_suggestions', sg, 'suggestion_repointed', sg.person_a === l.id ? { person_a: s.id } : { person_b: s.id });
  }
  for (const m of L.priorMerges) op('people_merges', m, 'earlier_merge_repointed', { survivor_id: s.id });

  // ---- the two people ----------------------------------------------------------------------------------------------
  op('people', s, 'survivor', { ...personSet, updated_by: actor, updated_at: NOW });
  op('people', l, 'loser_merged', { status: 'merged', merged_into_id: s.id, updated_by: actor, updated_at: NOW });
  bump('ops_total', ops.length);
  if (ops.length > MAX_MERGE_OPS) blockers.push({ code: 'TOO_BIG', message: `This merge changes ${ops.length} rows (the limit is ${MAX_MERGE_OPS}). Ask for help to do it in steps.` });
  return { blockers, fields, ops, counts, lines };
}
