// Reads one CSV line into a cleaned row and lists everything wrong with it (data model v3, section 9).
// Pure: no database. A row with an error is never applied. A warning is shown and the row still applies.
import { isFormulaCell } from '../csv.js';
import { HttpError } from '../errors.js';
import { UUID_RE } from '../ids.js';
import { normEmail, normPhone } from '../validate.js';
import { checkPostal, type Postal } from '../postal.js';

export interface Issue { code: string; message: string; field?: string }

export const RELATIONS = ['parent', 'step_parent', 'guardian', 'grandparent', 'sibling', 'other'] as const;
const LABELS = ['personal', 'work', 'school'] as const;
export const MAX_EMAILS = 4;

const KNOWN = new Set([
  'gender', 'phone', 'address_kind', 'address_line1', 'address_line2', 'city', 'region', 'postal_code', 'country',
  'ref', 'first_name', 'last_name', 'birth_year', 'is_player', 'preferred_channel', 'related_to', 'relation_start', 'mail_about', 'self_mail', 'roster',
  ...Array.from({ length: MAX_EMAILS }, (_, i) => [`email${i + 1}`, `email${i + 1}_label`]).flat(),
  ...[1, 2].flatMap((i) => [`phone${i}`, `phone${i}_consent`]),
]);
const PHONE_COLS = new Set(['phone', 'phone1', 'phone2']);

export interface ParsedRow {
  row_no: number; // 1 = first line after the header
  line: number; // line in the file
  ref: string;
  name: string;
  first_name: string;
  last_name: string;
  birth_year: number | null;
  gender: 'female' | 'male' | null;
  address: (Postal & { kind: string }) | null;
  is_player: boolean;
  emails: { address: string; norm: string; label: string }[];
  phones: string[]; // E.164, stored as contact points with channel sms (texting is not enabled)
  related_to: { ref: string; relation: string }[];
  relation_start: string | null;
  mail_about: 'all' | 'none';
  self_mail: boolean;
  roster: string | null;
  preferred_channel: 'email' | 'sms' | null;
}

export interface ReadRow { row: ParsedRow | null; errors: Issue[]; warnings: Issue[]; ref: string; name: string }

const err = (code: string, message: string, field?: string): Issue => ({ code, message, field });

/** Checks the header. Throws 400 when a column the import cannot work without is missing. */
export function checkHeader(header: string[]): { unknown: string[] } {
  const missing = ['ref', 'first_name', 'last_name'].filter((c) => !header.includes(c));
  if (missing.length) throw new HttpError(400, 'MISSING_COLUMNS', `The header row needs these columns: ${missing.join(', ')}`);
  const seen = new Set<string>();
  for (const h of header) {
    if (h && seen.has(h)) throw new HttpError(400, 'DUPLICATE_COLUMN', `The column ${h} appears twice`);
    seen.add(h);
  }
  return { unknown: header.filter((h) => h && !KNOWN.has(h)) };
}

const YES = new Set(['y', 'yes', 'true', '1']);
const NO = new Set(['n', 'no', 'false', '0']);

function yn(v: string, field: string, errors: Issue[], dflt = false): boolean {
  if (!v) return dflt;
  const s = v.toLowerCase();
  if (YES.has(s)) return true;
  if (NO.has(s)) return false;
  errors.push(err('BAD_YES_NO', `${field} must be y or n`, field));
  return dflt;
}

export { normPhone };

export const isRealDate = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export function readRow(header: string[], cells: string[], row_no: number, line: number, thisYear: number): ReadRow {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim())) {
    errors.push(err('TOO_MANY_CELLS', `The row has ${cells.length} cells but the header has ${header.length}`));
  }
  const get = (name: string): string => {
    const i = header.indexOf(name);
    return i >= 0 && i < cells.length ? cells[i].trim() : '';
  };

  // Formula characters. The cell is refused (the spreadsheet would run it when someone opens a report of this file).
  // A phone number may start with + when digits follow.
  for (let i = 0; i < header.length && i < cells.length; i++) {
    const v = cells[i].trim();
    if (!v || !isFormulaCell(v)) continue;
    if (PHONE_COLS.has(header[i]) && /^\+\d/.test(v)) continue;
    errors.push(err('FORMULA_CELL', `${header[i] || 'column ' + (i + 1)}: a cell may not start with = + - @ (it would run as a formula in a spreadsheet)`, header[i]));
  }

  const ref = get('ref');
  if (!ref) errors.push(err('MISSING_REF', 'ref is required', 'ref'));
  else if (ref.length > 64 || /[;:|]/.test(ref)) errors.push(err('BAD_REF', 'ref is at most 64 characters and has no ; : or |', 'ref'));
  const first = get('first_name');
  const last = get('last_name');
  if (!first) errors.push(err('MISSING_NAME', 'first_name is required', 'first_name'));
  if (!last) errors.push(err('MISSING_NAME', 'last_name is required', 'last_name'));
  for (const [k, v] of [['first_name', first], ['last_name', last]] as const) {
    if (v.length > 100) errors.push(err('NAME_TOO_LONG', `${k} is longer than 100 characters`, k));
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(v)) errors.push(err('BAD_CHARACTERS', `${k} has control characters`, k));
  }

  let birth: number | null = null;
  const by = get('birth_year');
  if (by) {
    if (!/^\d{4}$/.test(by)) errors.push(err('BAD_BIRTH_YEAR', 'birth_year is a 4 digit year. Full dates are not stored.', 'birth_year'));
    else if (+by < 1900 || +by > thisYear) errors.push(err('BAD_BIRTH_YEAR', `birth_year must be from 1900 to ${thisYear}`, 'birth_year'));
    else birth = +by;
  }

  const isPlayer = yn(get('is_player'), 'is_player', errors);
  const selfMail = yn(get('self_mail'), 'self_mail', errors);

  const emails: ParsedRow['emails'] = [];
  for (let i = 1; i <= MAX_EMAILS; i++) {
    const raw = get(`email${i}`);
    const lab = get(`email${i}_label`).toLowerCase();
    if (!raw) {
      if (lab) warnings.push(err('LABEL_WITHOUT_EMAIL', `email${i}_label has no email${i}`, `email${i}_label`));
      continue;
    }
    const norm = normEmail(raw);
    if (!norm) { errors.push(err('BAD_EMAIL', `email${i} "${raw.slice(0, 60)}" is not one email address`, `email${i}`)); continue; }
    if (lab && !(LABELS as readonly string[]).includes(lab)) { errors.push(err('BAD_LABEL', `email${i}_label must be one of ${LABELS.join(', ')}`, `email${i}_label`)); continue; }
    if (emails.some((e) => e.norm === norm)) { warnings.push(err('DUPLICATE_EMAIL_IN_ROW', `${norm} is listed twice on this row`, `email${i}`)); continue; }
    emails.push({ address: raw, norm, label: lab || 'personal' });
  }

  const phones: string[] = [];
  for (const c of ['phone', 'phone1', 'phone2']) {
    const raw = get(c);
    if (!raw) continue;
    const p = normPhone(raw);
    if (!p) warnings.push(err('BAD_PHONE', `${c} is not a phone number and is ignored`, c));
    else if (!phones.includes(p)) phones.push(p);
  }
  if (phones.length) warnings.push(err('PHONE_NOT_TEXTABLE', 'Phone numbers are saved as club records. Text messages are not enabled.', 'phone'));

  // gender: female or male (f, m), any case. Blank is "not recorded". Anything else is a row problem, never guessed.
  let gender: ParsedRow['gender'] = null;
  const g = get('gender').toLowerCase();
  if (g) {
    if (g === 'female' || g === 'f') gender = 'female';
    else if (g === 'male' || g === 'm') gender = 'male';
    else errors.push(err('BAD_GENDER', 'gender is female or male (or f, m). Leave it blank when not recorded.', 'gender'));
  }

  // Postal address: all-blank means none. Anything filled must be a whole address.
  let address: ParsedRow['address'] = null;
  const AC = ['address_line1', 'address_line2', 'city', 'region', 'postal_code', 'country'] as const;
  const kindRaw = get('address_kind').toLowerCase();
  if (kindRaw && !['home', 'mailing', 'other'].includes(kindRaw)) errors.push(err('BAD_ADDRESS_KIND', 'address_kind is home, mailing or other', 'address_kind'));
  if (AC.some((c) => get(c))) {
    const chk = checkPostal({ line1: get('address_line1'), line2: get('address_line2'), city: get('city'), region: get('region'), postal_code: get('postal_code'), country: get('country') });
    if ('error' in chk) errors.push(err(chk.error.code, chk.error.message, chk.error.field === 'line1' ? 'address_line1' : chk.error.field));
    else address = { ...chk.ok, kind: kindRaw || 'home' };
  } else if (kindRaw) warnings.push(err('KIND_WITHOUT_ADDRESS', 'address_kind has no address', 'address_kind'));

  let pref: ParsedRow['preferred_channel'] = null;
  const pc = get('preferred_channel').toLowerCase();
  if (pc) {
    if (pc !== 'email' && pc !== 'sms') errors.push(err('BAD_CHANNEL', 'preferred_channel is email or sms', 'preferred_channel'));
    else { pref = pc; warnings.push(err('PREFERRED_CHANNEL_NOT_USED', 'preferred_channel is not used yet (email is the only channel)', 'preferred_channel')); }
  }

  const related: ParsedRow['related_to'] = [];
  const rt = get('related_to');
  if (rt) {
    for (const tok of rt.split(';').map((t) => t.trim()).filter(Boolean)) {
      const at = tok.lastIndexOf(':');
      const r = at > 0 ? tok.slice(0, at).trim() : '';
      const rel = at > 0 ? tok.slice(at + 1).trim().toLowerCase() : '';
      if (!r || !(RELATIONS as readonly string[]).includes(rel)) {
        errors.push(err('BAD_RELATED_TO', `related_to "${tok.slice(0, 60)}" must look like P001:parent (relations: ${RELATIONS.join(', ')})`, 'related_to'));
        continue;
      }
      if (related.some((x) => x.ref === r && x.relation === rel)) { warnings.push(err('DUPLICATE_RELATION', `${r}:${rel} is listed twice`, 'related_to')); continue; }
      related.push({ ref: r, relation: rel });
    }
  }

  const rs = get('relation_start');
  if (rs && !isRealDate(rs)) errors.push(err('BAD_DATE', 'relation_start must be a date like 2026-09-01', 'relation_start'));
  const ma = get('mail_about').toLowerCase();
  if (ma && ma !== 'all' && ma !== 'none') errors.push(err('BAD_MAIL_ABOUT', 'mail_about is all or none', 'mail_about'));
  if (ma === 'none' && selfMail) warnings.push(err('MAIL_ABOUT_NONE_SELF', 'mail_about=none does not stop self_mail', 'mail_about'));
  if (!related.length && ma === 'all' && get('mail_about')) warnings.push(err('MAIL_ABOUT_NO_RELATIONS', 'mail_about has nothing to link: related_to is empty', 'mail_about'));
  if (!emails.length && (related.length && ma !== 'none')) warnings.push(err('NO_EMAIL_TO_LINK', 'This row has related_to but no email, so no mail links are made', 'email1'));
  if (!emails.length && selfMail) warnings.push(err('NO_EMAIL_TO_LINK', 'self_mail is y but the row has no email', 'self_mail'));

  const roster = get('roster') || null;
  const name = `${first} ${last}`.trim();

  if (errors.length) return { row: null, errors, warnings, ref, name };
  return {
    row: {
      row_no, line, ref, name, first_name: first, last_name: last, birth_year: birth, gender, address, is_player: isPlayer, emails, phones, related_to: related,
      relation_start: rs || null, mail_about: ma === 'none' ? 'none' : 'all', self_mail: selfMail, roster, preferred_channel: pref,
    },
    errors,
    warnings,
    ref,
    name,
  };
}

export const isUuid = (s: string): boolean => UUID_RE.test(s);
