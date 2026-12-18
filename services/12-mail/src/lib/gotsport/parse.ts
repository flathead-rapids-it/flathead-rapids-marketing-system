// Reads a GotSport export (players, coaches or teams) into small cleaned rows. Pure: no database.
// Only the columns the import uses are kept. Health data, insurance, physician and emergency contacts are never read.
// Lines of the same person are joined into one row (same name + gender + birth date), and a parent who appears on several
// lines is one entity, so preview and apply count each person once.
import { checkPostal, type Postal } from '../postal.js';
import { normEmail, normPhone } from '../validate.js';
import { exportEndYear } from './season-infer.js';

export type Kind = 'players' | 'coaches' | 'teams';
export interface Issue { code: string; message: string }

export const norm = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Edit distance, stopping early above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Which file is this? Decided by the header only, never by the file name. */
export function detectKind(header: string[]): Kind | null {
  const has = (...c: string[]) => c.every((x) => header.includes(x));
  if (has('team id', 'gotsoccer team id', 'primary coach')) return 'teams';
  if (has('id', 'first name', 'last name', 'date of birth', 'parent one first name')) return 'players';
  if (has('first name', 'last name', 'date of birth') && !header.includes('parent one first name')) return 'coaches';
  return null;
}

export interface ContactData {
  emails: { address: string; norm: string }[];
  phones: string[];
  postal: Postal | null;
}
export interface ParentData extends ContactData { first_name: string; last_name: string; ek: string }
export interface PersonRow extends ContactData {
  gs_ids: string[];
  first_name: string;
  last_name: string;
  gender: 'male' | 'female' | null;
  birth_date: string | null;
  team_ids: string[]; // GotSport team ids (players only)
  parents: ParentData[];
  near_in_file: boolean; // another line in this file looks like the same person (typo): flagged, never joined
}
export interface TeamRow {
  gs_team_id: string; gotsoccer_id: string | null; name: string; gender: 'male' | 'female' | 'coed' | null; age: string | null; level: string | null;
  export_end_year: number | null; // the season the export was made for, from its own date-of-birth column (see season-infer.ts)
  staff: { role: 'coach' | 'assistant_coach' | 'manager'; name: string; email: string | null; phone: string | null }[];
}
export interface ParsedRow<T> { row_no: number; ref: string; label: string; data: T | null; errors: Issue[]; warnings: Issue[] }
export interface ParsedFile {
  kind: Kind;
  rows: ParsedRow<PersonRow | TeamRow>[];
  notes: { lines: number; rows_after_join: number; lines_joined: number; unused_columns: string[] };
}

const err = (code: string, message: string): Issue => ({ code, message });
const blank = (v: string | undefined): string => {
  const s = (v ?? '').trim();
  return /^(null|n\/a|none|-)$/i.test(s) ? '' : s;
};

export const isRealDate = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function dateOf(raw: string): string | null {
  if (isRealDate(raw)) return raw;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (m) { const d = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; return isRealDate(d) ? d : null; }
  return null;
}

function genderOf(raw: string): 'male' | 'female' | null | 'bad' {
  const g = raw.toLowerCase();
  if (!g) return null;
  if (g === 'm' || g === 'male') return 'male';
  if (g === 'f' || g === 'female') return 'female';
  return 'bad';
}

const USED = {
  players: ['id', 'first name', 'last name', 'gender', 'date of birth', 'email', 'alternate email', 'address', 'address (continued)', 'city', 'state/province', 'postal code', 'five digit zip', 'mobile phone number', 'alternate phone number', 'team',
    ...['one', 'two'].flatMap((n) => ['first name', 'last name', 'email', 'address1', 'address2', 'city', 'state', 'zip', 'phone number', 'alternate phone number'].map((c) => `parent ${n} ${c}`))],
  coaches: ['first name', 'last name', 'gender', 'date of birth', 'email', 'alternate email', 'address', 'address (continued)', 'city', 'state/province', 'postal code', 'five digit zip', 'mobile phone number', 'alternate phone number', 'id number'],
  teams: ['team id', 'team', 'gender', 'age', 'level', 'gotsoccer team id', 'primary coach', 'primary coach phone', 'primary coach email', 'secondary coach', 'secondary coach phone', 'secondary coach email',
    'primary manager', 'primary manager phone', 'primary manager email', 'secondary manager', 'secondary manager phone', 'secondary manager email',
    'calendar year (jan-1 to dec-31) date of birth'],
};

function contactOf(emails: string[], phones: string[], addr: { line1: string; line2: string; city: string; state: string; zip: string }, warnings: Issue[], who: string): ContactData {
  const out: ContactData = { emails: [], phones: [], postal: null };
  for (const raw of emails) {
    if (!raw) continue;
    const n = normEmail(raw);
    if (!n) { warnings.push(err('BAD_EMAIL', `${who}: an email is not one address and is skipped`)); continue; }
    if (!out.emails.some((e) => e.norm === n)) out.emails.push({ address: raw, norm: n });
  }
  for (const raw of phones) {
    if (!raw) continue;
    const p = normPhone(raw);
    if (!p) { warnings.push(err('BAD_PHONE', `${who}: a phone number is not valid and is skipped`)); continue; }
    if (!out.phones.includes(p)) out.phones.push(p);
  }
  if (addr.line1 || addr.city || addr.zip) {
    const chk = checkPostal({ line1: addr.line1, line2: addr.line2, city: addr.city, region: addr.state, postal_code: addr.zip.slice(0, 10) });
    if ('error' in chk) warnings.push(err('BAD_POSTAL', `${who}: the postal address is incomplete (${chk.error.field}) and is skipped`));
    else out.postal = chk.ok;
  }
  return out;
}

const mergeContacts = (into: ContactData, from: ContactData) => {
  for (const e of from.emails) if (!into.emails.some((x) => x.norm === e.norm)) into.emails.push(e);
  for (const p of from.phones) if (!into.phones.includes(p)) into.phones.push(p);
  if (!into.postal) into.postal = from.postal;
};

function parsePeople(kind: 'players' | 'coaches', header: string[], lines: { line: number; cells: string[] }[]): ParsedFile {
  const idx = new Map(header.map((h, i) => [h, i]));
  const rows: ParsedRow<PersonRow>[] = [];
  const byKey = new Map<string, ParsedRow<PersonRow>>();
  const entities: { norm: string; p: ParentData }[] = [];
  let joined = 0;
  let n = 0;

  for (const l of lines) {
    const g = (c: string) => blank(idx.has(c) ? l.cells[idx.get(c)!] : '');
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const first = g('first name');
    const last = g('last name');
    const ref = kind === 'players' ? g('id') : g('id number');
    if (!first || !last) errors.push(err('MISSING_NAME', 'first and last name are required'));
    for (const v of [first, last]) {
      // eslint-disable-next-line no-control-regex
      if (v.length > 100 || /[\u0000-\u001f\u007f]/.test(v)) errors.push(err('BAD_NAME', 'a name is too long or has control characters'));
    }
    const gender = genderOf(g('gender'));
    if (gender === 'bad') { errors.push(err('BAD_GENDER', 'gender is not m or f')); }
    const rawDob = g('date of birth');
    const dob = rawDob ? dateOf(rawDob) : null;
    if (rawDob && !dob) errors.push(err('BAD_DOB', 'date of birth is not a date'));
    if (dob && (dob < '1900-01-01' || dob > new Date().toISOString().slice(0, 10))) errors.push(err('BAD_DOB', 'date of birth is out of range'));
    const label = `${first} ${last}`.trim();
    if (errors.length) { rows.push({ row_no: ++n, ref, label, data: null, errors, warnings }); continue; }
    if (!dob) warnings.push(err('BLANK_DOB', 'no date of birth: matched only by GotSport id, or held when the name is already known'));
    if (!gender) warnings.push(err('BLANK_GENDER', 'no gender: matched only by GotSport id, or held when the name is already known'));

    const contact = contactOf(
      [g('email'), g('alternate email')],
      [g('mobile phone number'), g('alternate phone number')],
      { line1: g('address'), line2: g('address (continued)'), city: g('city'), state: g('state/province'), zip: g('postal code') || g('five digit zip') },
      warnings, 'person'
    );
    const parents: ParentData[] = [];
    const teamIds: string[] = [];
    if (kind === 'players') {
      for (const t of g('team').split(';').map((x) => x.trim()).filter(Boolean)) if (!teamIds.includes(t)) teamIds.push(t);
      for (const w of ['one', 'two']) {
        const pf = g(`parent ${w} first name`);
        const pl = g(`parent ${w} last name`);
        if (!pf && !pl) continue;
        if (!pf || !pl) { warnings.push(err('PARENT_NAME_INCOMPLETE', `parent ${w} has only part of a name and is skipped`)); continue; }
        const pc = contactOf(
          [g(`parent ${w} email`)], [g(`parent ${w} phone number`), g(`parent ${w} alternate phone number`)],
          { line1: g(`parent ${w} address1`), line2: g(`parent ${w} address2`), city: g(`parent ${w} city`), state: g(`parent ${w} state`), zip: g(`parent ${w} zip`) },
          warnings, `parent ${w}`
        );
        // Same person on another line? Same full name and one shared email, phone or street line.
        const nm = norm(`${pf} ${pl}`);
        let ent = entities.find((e) => e.norm === nm && (
          e.p.emails.some((x) => pc.emails.some((y) => y.norm === x.norm)) || e.p.phones.some((x) => pc.phones.includes(x)) ||
          (!!e.p.postal && !!pc.postal && norm(e.p.postal.line1) === norm(pc.postal.line1) && e.p.postal.postal_code === pc.postal.postal_code)));
        if (!ent) { ent = { norm: nm, p: { first_name: pf, last_name: pl, ek: `${nm}#${entities.length + 1}`, ...pc } }; entities.push(ent); }
        else mergeContacts(ent.p, pc);
        if (!parents.includes(ent.p)) parents.push(ent.p);
      }
    }
    const data: PersonRow = { gs_ids: ref ? [ref] : [], first_name: first, last_name: last, gender: gender === 'bad' ? null : gender, birth_date: dob, ...contact, team_ids: teamIds, parents, near_in_file: false };

    // One person per name + gender + birth date. Without all three the line stands alone.
    const key = dob && gender ? `${norm(first)}|${norm(last)}|${gender}|${dob}` : '';
    const prior = key ? byKey.get(key) : undefined;
    if (prior) {
      const p = prior.data!;
      for (const id of data.gs_ids) if (!p.gs_ids.includes(id)) p.gs_ids.push(id);
      mergeContacts(p, data);
      for (const t of data.team_ids) if (!p.team_ids.includes(t)) p.team_ids.push(t);
      for (const x of data.parents) if (!p.parents.includes(x)) p.parents.push(x);
      joined++;
      continue;
    }
    const row: ParsedRow<PersonRow> = { row_no: ++n, ref, label, data, errors, warnings };
    rows.push(row);
    if (key) byKey.set(key, row);
  }

  // Look-alikes inside the file (same birth date and gender, names one or two letters apart): flagged for a person to look at.
  const bucket = new Map<string, ParsedRow<PersonRow>[]>();
  for (const r of rows) {
    const d = r.data;
    if (!d || !d.birth_date || !d.gender) continue;
    const k = `${d.birth_date}|${d.gender}`;
    const list = bucket.get(k) ?? [];
    for (const o of list) {
      const a = norm(`${o.data!.first_name} ${o.data!.last_name}`);
      const b = norm(`${d.first_name} ${d.last_name}`);
      if (editDistance(a, b, 2) <= 2) { d.near_in_file = true; break; }
    }
    list.push(r);
    bucket.set(k, list);
  }
  const unused = header.filter((h) => h && !USED[kind].includes(h));
  return { kind, rows, notes: { lines: lines.length, rows_after_join: rows.length, lines_joined: joined, unused_columns: unused } };
}

function parseTeams(header: string[], lines: { line: number; cells: string[] }[]): ParsedFile {
  const idx = new Map(header.map((h, i) => [h, i]));
  const rows: ParsedRow<TeamRow>[] = [];
  const seen = new Set<string>();
  let n = 0;
  for (const l of lines) {
    const g = (c: string) => blank(idx.has(c) ? l.cells[idx.get(c)!] : '');
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const id = g('team id');
    const name = g('team');
    if (!id) errors.push(err('MISSING_TEAM_ID', 'Team ID is required'));
    else if (seen.has(id)) errors.push(err('DUPLICATE_TEAM_ID', 'this Team ID is on an earlier line'));
    if (!name) errors.push(err('MISSING_NAME', 'team name is required'));
    if (name.length > 120) errors.push(err('BAD_NAME', 'team name is too long'));
    if (id) seen.add(id);
    const gr = g('gender').toLowerCase();
    const gender = gr === 'm' ? 'male' : gr === 'f' ? 'female' : gr === 'c' ? 'coed' : null;
    if (gr && !gender) warnings.push(err('BAD_GENDER', 'team gender is not m, f or c and is ignored'));
    const staff: TeamRow['staff'] = [];
    for (const [col, role] of [['primary coach', 'coach'], ['secondary coach', 'assistant_coach'], ['primary manager', 'manager'], ['secondary manager', 'manager']] as const) {
      const nm = g(col);
      if (!nm) continue;
      const email = normEmail(g(`${col} email`));
      const phone = normPhone(g(`${col} phone`));
      if (!email && !phone) warnings.push(err('STAFF_NO_CONTACT', `${col} has no email or phone, so they cannot be found`));
      staff.push({ role, name: nm, email, phone });
    }
    rows.push({ row_no: ++n, ref: id, label: name, data: errors.length ? null : { gs_team_id: id, gotsoccer_id: g('gotsoccer team id') || null, name, gender, age: g('age') || null, level: g('level') || null,
      export_end_year: exportEndYear(g('calendar year (jan-1 to dec-31) date of birth'), g('age') || null), staff }, errors, warnings });
  }
  return { kind: 'teams', rows, notes: { lines: lines.length, rows_after_join: rows.length, lines_joined: 0, unused_columns: header.filter((h) => h && !USED.teams.includes(h)) } };
}

export function parseGotSport(kind: Kind, header: string[], lines: { line: number; cells: string[] }[]): ParsedFile {
  return kind === 'teams' ? parseTeams(header, lines) : parsePeople(kind, header, lines);
}
