// One GotSport row: decide what it means for the database (dry run) or do it (apply). ONE code path for both, so the
// preview and the apply cannot disagree: every write below is guarded by `ctx.dry`, every count is made next to its write.
//
// Match order for a person (never merged silently):
//   1. exact: same name + gender + birth date (case, accents and punctuation do not matter)
//   2. same name + birth date where one side has no gender (the blank is filled)
//   3. a GotSport id seen before (gs_person_ids)
//   else a new person. Look-alikes are written to gs_dup_suggestions for a person to review.
//   A row with a blank birth date or gender whose name is already known is HELD (not applied) and listed for review.
// Parents have no birth date in the file, so they match by: an existing link of this player with the same name, then the
// same name + one shared email, phone or street, else a new person. A shared contact with a different name is only suggested.
// Additive only: nothing is overwritten. Blank cells change nothing. Removed addresses and ended links are never added back.
import { writeAudit } from '../audit.js';
import type { Queryable } from '../db.js';
import { HttpError } from '../errors.js';
import { touchPerson } from '../people.js';
import { MAX_POSTAL_PER_PERSON, postalKey, type Postal } from '../postal.js';
import { addMembership, endMembership } from '../roster.js';
import { assumedTermOf, inferSeason, isInferMode, type SeasonSpec } from './season-infer.js';
import { MAX_ADDRESSES_PER_PERSON, MAX_PHONES_PER_PERSON } from '../tx.js';
import { mergedNames, survivorOfMergedIdentity } from './merge.js';
import { editDistance, norm, type ContactData, type Issue, type ParentData, type PersonRow, type TeamRow } from './parse.js';

export const CHANGE_KEYS = ['people_new', 'people_filled', 'gs_ids_linked', 'contact_emails_added', 'contact_phones_added', 'postal_added', 'relationships_added',
  'roster_added', 'roster_moved', 'roster_ended', 'teams_new', 'teams_changed', 'teams_refiled', 'roster_refiled', 'seasons_new', 'coach_links_added', 'coach_links_ended', 'suggestions_new'] as const;
export const INFO_KEYS = ['people_matched', 'rows_new', 'rows_matched', 'rows_held', 'possible_duplicates', 'teams_matched', 'teams_unknown_season', 'staff_not_found', 'team_ids_unknown'] as const;

export interface Ctx { q: Queryable; dry: boolean; actor: string; day: string; run: { id: string; season_id: string; kind: string; season_mode?: string | null }; virtual: Set<string> }
export interface RowResult { outcome: 'new' | 'matched' | 'held'; counts: Record<string, number>; warnings: Issue[]; person_id?: string; created: string[] }

const bump = (c: Record<string, number>, k: string, n = 1) => { if (n) c[k] = (c[k] ?? 0) + n; };
const PCOLS = `id, first_name, last_name, gender, to_char(birth_date, 'YYYY-MM-DD') AS dob, birth_year, is_player, status`;
const matchable = (p: any) => p.status === 'active' || p.status === 'inactive';
const fullNorm = (p: { first_name: string; last_name: string }) => norm(`${p.first_name} ${p.last_name}`);
const nameEq = (p: any, d: { first_name: string; last_name: string }) => norm(p.first_name) === norm(d.first_name) && norm(p.last_name) === norm(d.last_name);

async function suggest(ctx: Ctx, c: Record<string, number>, a: string, b: string | null, reason: string) {
  const { rows } = await ctx.q.query(
    `SELECT id FROM gs_dup_suggestions WHERE reason = $3 AND ((person_a = $1 AND person_b IS NOT DISTINCT FROM $2) OR (person_a IS NOT DISTINCT FROM $2 AND person_b = $1)) LIMIT 1`, [a, b, reason]);
  if (rows[0]) return;
  if (ctx.dry) { bump(c, 'suggestions_new'); return; }
  await ctx.q.query(`INSERT INTO gs_dup_suggestions (person_a, person_b, reason, run_id) VALUES ($1, $2, $3, $4)`, [a, b, reason, ctx.run.id]);
  bump(c, 'suggestions_new');
}

// ---- contacts --------------------------------------------------------------------------------------------------
async function attachContacts(ctx: Ctx, personId: string | null, d: ContactData, c: Record<string, number>) {
  const { q } = ctx;
  const existing = async (channel: 'email' | 'sms', norm_: string) => {
    if (!personId) return { cp: undefined as string | undefined, link: undefined as any };
    const cp = (await q.query(`SELECT id FROM contact_points WHERE channel = $1 AND address_norm = $2`, [channel, norm_])).rows[0]?.id as string | undefined;
    const link = cp ? (await q.query(`SELECT id, removed_at FROM person_contact_points WHERE person_id = $1 AND contact_point_id = $2`, [personId, cp])).rows[0] : undefined;
    return { cp, link };
  };
  const activeCount = async (channel: string) => personId
    ? Number((await q.query(`SELECT COUNT(*)::int AS n FROM person_contact_points p JOIN contact_points k ON k.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL AND k.channel = $2`, [personId, channel])).rows[0].n)
    : 0;
  const hasPrimary = personId ? !!(await q.query(`SELECT id FROM person_contact_points WHERE person_id = $1 AND is_primary AND removed_at IS NULL LIMIT 1`, [personId])).rows[0] : false;
  let primarySet = hasPrimary;

  for (const [channel, items] of [['email', d.emails.map((e) => ({ norm: e.norm, address: e.address }))], ['sms', d.phones.map((p) => ({ norm: p, address: p }))]] as const) {
    let n = await activeCount(channel);
    const max = channel === 'email' ? MAX_ADDRESSES_PER_PERSON : MAX_PHONES_PER_PERSON;
    for (const it of items) {
      const { cp, link } = await existing(channel, it.norm);
      if (link) continue; // already linked, or removed earlier and not added back
      if (n >= max) continue;
      n++;
      bump(c, channel === 'email' ? 'contact_emails_added' : 'contact_phones_added');
      if (ctx.dry) continue;
      let cpId = cp;
      if (!cpId) {
        const ins = await q.query(`INSERT INTO contact_points (channel, address, address_norm) VALUES ($1, $2, $3) ON CONFLICT (channel, address_norm) DO NOTHING RETURNING id`, [channel, it.address, it.norm]);
        cpId = ins.rows[0]?.id ?? (await q.query(`SELECT id FROM contact_points WHERE channel = $1 AND address_norm = $2`, [channel, it.norm])).rows[0].id;
      }
      const primary = channel === 'email' && !primarySet;
      if (primary) primarySet = true;
      const { rows } = await q.query(
        `INSERT INTO person_contact_points (person_id, contact_point_id, label, priority, is_primary, added_by) VALUES ($1, $2, $3, 100, $4, $5) RETURNING id`,
        [personId, cpId, channel === 'email' ? 'personal' : 'mobile', primary, ctx.actor]);
      await writeAudit(q, { entity: 'person_email', entity_id: rows[0].id, person_id: personId, action: 'create', actor: ctx.actor, changes: { contact_point_id: [null, cpId], channel: [null, channel] } });
    }
  }
  if (d.postal) {
    const have = personId ? (await q.query(`SELECT kind, line1, line2, postal_code, country FROM person_postal_addresses WHERE person_id = $1 AND removed_at IS NULL`, [personId])).rows : [];
    const p: Postal = d.postal;
    if (!have.some((r: any) => postalKey(r.kind, r) === postalKey('home', p)) && have.length < MAX_POSTAL_PER_PERSON) {
      bump(c, 'postal_added');
      if (!ctx.dry) {
        const { rows } = await q.query(
          `INSERT INTO person_postal_addresses (person_id, kind, line1, line2, city, region, postal_code, country, created_by, updated_by) VALUES ($1, 'home', $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
          [personId, p.line1, p.line2, p.city, p.region, p.postal_code, p.country, ctx.actor]);
        await writeAudit(q, { entity: 'person', entity_id: rows[0].id, person_id: personId, action: 'create', actor: ctx.actor, changes: { postal_address_id: [null, rows[0].id] } });
      }
    }
  }
}

// ---- people ----------------------------------------------------------------------------------------------------
interface Resolved { id: string | null; outcome: 'new' | 'matched' | 'held'; person?: any }

async function resolveByIdentity(ctx: Ctx, d: PersonRow, kind: 'player' | 'coach', c: Record<string, number>): Promise<Resolved> {
  const { q } = ctx;
  const byDob = d.birth_date ? (await q.query(`SELECT ${PCOLS} FROM people WHERE birth_date = $1::date`, [d.birth_date])).rows : [];
  const byName = (await q.query(`SELECT ${PCOLS} FROM people WHERE lower(last_name) = $1`, [d.last_name.trim().toLowerCase()])).rows;
  const seen = new Set<string>();
  const cands = [...byDob, ...byName].filter((p) => matchable(p) && !seen.has(p.id) && seen.add(p.id));

  const exact = d.birth_date && d.gender ? cands.find((p) => nameEq(p, d) && p.dob === d.birth_date && p.gender === d.gender) : undefined;
  const partial = !exact && d.birth_date ? cands.find((p) => nameEq(p, d) && p.dob === d.birth_date && (!p.gender || !d.gender)) : undefined;
  let match = exact ?? partial;
  if (!match && d.gs_ids.length) {
    const { rows } = await q.query(`SELECT person_id FROM gs_person_ids WHERE kind = $1 AND ext_id = ANY($2::text[])`, [kind, d.gs_ids]);
    if (rows[0]) match = (await q.query(`SELECT ${PCOLS} FROM people WHERE id = $1`, [rows[0].person_id])).rows[0];
    if (match && !matchable(match)) match = undefined;
  }
  if (!match) {
    // a person merged away earlier: the survivor stands for them, so a re-import never makes the loser again
    const sid = await survivorOfMergedIdentity(q, d);
    if (sid) {
      match = (await q.query(`SELECT ${PCOLS} FROM people WHERE id = $1`, [sid])).rows[0];
      if (match && !matchable(match)) match = undefined;
    }
  }
  if (match) return { id: match.id, outcome: 'matched', person: match };

  const incomplete = !d.birth_date || !d.gender;
  const same = cands.filter((p) => nameEq(p, d));
  if (incomplete && same.length) {
    for (const p of same) await suggest(ctx, c, p.id, null, 'same_name_blank_field');
    return { id: null, outcome: 'held' };
  }
  return { id: null, outcome: 'new', person: { cands } };
}

async function lookalikes(ctx: Ctx, c: Record<string, number>, d: PersonRow, cands: any[], newId: string | null): Promise<number> {
  let found = 0;
  for (const p of cands) {
    let reason: string | null = null;
    const eq = nameEq(p, d);
    if (eq && p.dob && d.birth_date && p.dob !== d.birth_date && (!p.gender || !d.gender || p.gender === d.gender)) reason = 'same_name_other_birth_date';
    else if (eq && p.dob && p.dob === d.birth_date && p.gender && d.gender && p.gender !== d.gender) reason = 'same_birth_date_other_gender';
    else if (!eq && p.dob && p.dob === d.birth_date && p.gender === d.gender && editDistance(fullNorm(p), fullNorm(d), 2) <= 2) reason = 'name_typo';
    else if (eq && !p.dob) reason = 'same_name_blank_field';
    if (!reason) continue;
    found++;
    if (ctx.dry || newId) await suggest(ctx, c, p.id, newId, reason);
  }
  return found;
}

async function createPerson(ctx: Ctx, d: { first_name: string; last_name: string; gender: string | null; birth_date: string | null }, isPlayer: boolean): Promise<string> {
  const { rows } = await ctx.q.query(
    `INSERT INTO people (first_name, last_name, birth_year, birth_date, gender, is_player, source, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, 'csv', $7, $7) RETURNING id`,
    [d.first_name, d.last_name, d.birth_date ? Number(d.birth_date.slice(0, 4)) : null, d.birth_date, d.gender, isPlayer, ctx.actor]);
  const id = rows[0].id as string;
  await writeAudit(ctx.q, { entity: 'person', entity_id: id, person_id: id, action: 'create', actor: ctx.actor, changes: { source: [null, 'csv'], is_player: [null, isPlayer], run_id: [null, ctx.run.id] } });
  return id;
}

async function fillPerson(ctx: Ctx, c: Record<string, number>, p: any, d: PersonRow, isPlayer: boolean) {
  const set: string[] = [];
  const vals: unknown[] = [p.id];
  const changes: Record<string, unknown[]> = {};
  const add = (col: string, v: unknown, key: string, cast = '') => { vals.push(v); set.push(`${col} = $${vals.length}${cast}`); changes[key] = [null, v]; };
  if (!p.dob && d.birth_date) add('birth_date', d.birth_date, 'birth_date', '::date');
  if (p.birth_year == null && d.birth_date) add('birth_year', Number(d.birth_date.slice(0, 4)), 'birth_year');
  if (!p.gender && d.gender) add('gender', d.gender, 'gender');
  if (isPlayer && !p.is_player) { set.push('is_player = true'); changes.is_player = [false, true]; }
  if (!set.length) return;
  bump(c, 'people_filled');
  if (ctx.dry) return;
  vals.push(ctx.actor);
  await ctx.q.query(`UPDATE people SET ${set.join(', ')}, updated_by = $${vals.length}, updated_at = NOW() WHERE id = $1`, vals);
  await writeAudit(ctx.q, { entity: 'person', entity_id: p.id, person_id: p.id, action: 'update', actor: ctx.actor, changes: { ...changes, run_id: [null, ctx.run.id] } });
}

async function linkGsIds(ctx: Ctx, c: Record<string, number>, personId: string | null, kind: 'player' | 'coach', ids: string[]) {
  for (const id of ids) {
    const have = (await ctx.q.query(`SELECT person_id FROM gs_person_ids WHERE kind = $1 AND ext_id = $2`, [kind, id])).rows[0];
    if (have) continue;
    bump(c, 'gs_ids_linked');
    if (!ctx.dry) await ctx.q.query(`INSERT INTO gs_person_ids (kind, ext_id, person_id, run_id) VALUES ($1, $2, $3, $4) ON CONFLICT (kind, ext_id) DO NOTHING`, [kind, id, personId, ctx.run.id]);
  }
}

// ---- parents ---------------------------------------------------------------------------------------------------
async function resolveParent(ctx: Ctx, p: ParentData, playerId: string | null): Promise<{ id: string | null; virtual: boolean; isNew: boolean; variants: string[] }> {
  const { q } = ctx;
  const nm = norm(`${p.first_name} ${p.last_name}`);
  if (playerId) {
    const { rows } = await q.query(
      `SELECT c.id, c.first_name, c.last_name FROM person_relationships r JOIN people c ON c.id = r.contact_id WHERE r.player_id = $1 AND c.status IN ('active', 'inactive')`, [playerId]);
    const alias = await mergedNames(q, rows.map((r) => r.id));
    const hit = rows.find((r) => (fullNorm(r) === nm || alias.get(r.id)?.has(nm)) && r.id !== playerId);
    if (hit) return { id: hit.id, virtual: false, isNew: false, variants: [] };
  }
  const found = new Map<string, any>();
  const grab = (rows: any[]) => { for (const r of rows) found.set(r.id, r); };
  const sel = `SELECT DISTINCT pe.id, pe.first_name, pe.last_name, pe.is_player FROM contact_points k JOIN person_contact_points pc ON pc.contact_point_id = k.id AND pc.removed_at IS NULL JOIN people pe ON pe.id = pc.person_id WHERE pe.status IN ('active', 'inactive')`;
  if (p.emails.length) grab((await q.query(`${sel} AND k.channel = 'email' AND k.address_norm = ANY($1::text[])`, [p.emails.map((e) => e.norm)])).rows);
  if (p.phones.length) grab((await q.query(`${sel} AND k.channel = 'sms' AND k.address_norm = ANY($1::text[])`, [p.phones])).rows);
  if (p.postal) {
    grab((await q.query(
      `SELECT DISTINCT pe.id, pe.first_name, pe.last_name, pe.is_player FROM person_postal_addresses a JOIN people pe ON pe.id = a.person_id
        WHERE a.removed_at IS NULL AND pe.status IN ('active', 'inactive') AND lower(a.line1) = $1 AND a.postal_code IS NOT DISTINCT FROM $2`, [p.postal.line1.toLowerCase(), p.postal.postal_code])).rows);
  }
  if (playerId) found.delete(playerId); // a parent with the player's own name and contact (Sr / Jr) is another person
  const people = [...found.values()];
  const alias = await mergedNames(q, people.map((r) => r.id));
  const same = people.find((r) => fullNorm(r) === nm || alias.get(r.id)?.has(nm));
  if (same) return { id: same.id, virtual: false, isNew: false, variants: [] };
  const key = `ent:${p.ek}`;
  if (ctx.dry && ctx.virtual.has(key)) return { id: null, virtual: true, isNew: false, variants: [] };
  // same contact, nearly the same name: suggested for review, never merged
  // Family members share contacts, so only a close first name counts: one letter apart, or one is the start of the other (Alex, Alexander).
  const f1 = norm(p.first_name);
  const close = (f2: string) => f2 !== f1 && (editDistance(f1, f2, 1) <= 1 || (Math.min(f1.length, f2.length) >= 3 && (f1.startsWith(f2) || f2.startsWith(f1))));
  const variants = people.filter((r) => !r.is_player && norm(r.last_name) === norm(p.last_name) && close(norm(r.first_name))).map((r) => r.id as string);
  return { id: null, virtual: false, isNew: true, variants };
}

const isInfer = (ctx: Ctx) => isInferMode(ctx.run.season_mode);

// ---- roster ----------------------------------------------------------------------------------------------------
async function teamsByGsId(ctx: Ctx, ids: string[]): Promise<Map<string, any>> {
  if (!ids.length) return new Map();
  // one season: only that season's teams. Inferred seasons: a GotSport team id is one team, in whatever season it was filed.
  const { rows } = isInfer(ctx)
    ? await ctx.q.query(`SELECT id, season_id, status, gotsport_team_id FROM teams WHERE gotsport_team_id = ANY($1::text[]) ORDER BY created_at DESC, id`, [ids])
    : await ctx.q.query(`SELECT id, season_id, status, gotsport_team_id FROM teams WHERE season_id = $1 AND gotsport_team_id = ANY($2::text[])`, [ctx.run.season_id, ids]);
  return new Map(rows.map((r) => [r.gotsport_team_id, r]).reverse() as [string, any][]); // the oldest row wins when an id was filed twice
}

async function syncPlayerRoster(ctx: Ctx, c: Record<string, number>, w: Issue[], personId: string | null, teamIds: string[]) {
  const teams = await teamsByGsId(ctx, teamIds);
  const desired = [...teams.values()].filter((t) => t.status === 'active');
  for (const id of teamIds) if (!teams.has(id)) { bump(c, 'team_ids_unknown'); w.push({ code: 'TEAM_NOT_FOUND', message: `team ${id} is not in this season: import the teams file first` }); }
  // Rows are only ended inside the seasons the person is listed in now. shortcut: with inferred seasons, a player listed on
  // no known team ends nothing (the file does not say which season they left). Upgrade when the owner wants that.
  const scope = isInfer(ctx) ? [...new Set(desired.map((t) => t.season_id as string))] : [ctx.run.season_id];
  const cur = personId && scope.length
    ? (await ctx.q.query(
      `SELECT m.id, m.team_id, m.source FROM roster_memberships m JOIN teams t ON t.id = m.team_id
        WHERE m.person_id = $1 AND m.role = 'player' AND m.ended_on IS NULL AND t.season_id = ANY($2::uuid[]) AND t.gotsport_team_id IS NOT NULL`, [personId, scope])).rows
    : [];
  const toAdd = desired.filter((t) => !cur.some((m) => m.team_id === t.id));
  const toEnd = cur.filter((m) => m.source === 'gotsport' && !desired.some((t) => t.id === m.team_id));
  const moved = Math.min(toAdd.length, toEnd.length);
  bump(c, 'roster_moved', moved);
  bump(c, 'roster_added', toAdd.length - moved);
  bump(c, 'roster_ended', toEnd.length - moved);
  if (ctx.dry || (!toAdd.length && !toEnd.length)) return;
  for (const m of toEnd) await endMembership(ctx.q, ctx.actor, m.id, ctx.day);
  if (toAdd.length) {
    const person = await touchPerson(ctx.q, personId!, ctx.actor);
    for (const t of toAdd) {
      const row = await addMembership(ctx.q, ctx.actor, { team: t, person, role: 'player', started_on: ctx.day });
      await ctx.q.query(`UPDATE roster_memberships SET source = 'gotsport' WHERE id = $1`, [row.id]);
    }
  }
}

// ---- one person row (players and coaches) ----------------------------------------------------------------------
export async function processPerson(ctx: Ctx, d: PersonRow, kind: 'player' | 'coach'): Promise<RowResult> {
  const c: Record<string, number> = {};
  const warnings: Issue[] = [];
  const created: string[] = [];
  const isPlayer = kind === 'player';
  const res = await resolveByIdentity(ctx, d, kind, c);

  if (res.outcome === 'held') {
    bump(c, 'rows_held'); bump(c, 'possible_duplicates');
    warnings.push({ code: 'HELD', message: 'Not applied: the date of birth or gender is blank and this name is already known. See Possible duplicates.' });
    return { outcome: 'held', counts: c, warnings, created };
  }
  let personId = res.id;
  let isNew = false;
  if (res.outcome === 'matched') {
    bump(c, 'people_matched'); bump(c, 'rows_matched');
    await fillPerson(ctx, c, res.person, d, isPlayer);
  } else {
    isNew = true;
    bump(c, 'people_new'); bump(c, 'rows_new');
    const found = await lookalikes(ctx, c, d, res.person.cands, null);
    if (found || d.near_in_file) bump(c, 'possible_duplicates');
    if (ctx.dry && !found && d.near_in_file) bump(c, 'suggestions_new'); // the look-alike is another row of this file: apply finds it once that row is in
    if (!ctx.dry) {
      personId = await createPerson(ctx, d, isPlayer);
      await lookalikes(ctx, c, d, res.person.cands, personId);
    }
  }
  if (!ctx.dry && !personId) throw new Error('no person id');
  const pid = ctx.dry ? (isNew ? null : personId) : personId;
  await linkGsIds(ctx, c, pid, kind, d.gs_ids);

  // The player's own address list leaves out an address a parent already uses on the same line (the family address).
  const parentEmails = new Set(d.parents.flatMap((p) => p.emails.map((e) => e.norm)));
  const own: ContactData = { ...d, emails: d.emails.filter((e) => !parentEmails.has(e.norm) || !isPlayer) };
  await attachContacts(ctx, pid, own, c);
  if (isPlayer) await syncPlayerRoster(ctx, c, warnings, pid, d.team_ids);

  for (const p of d.parents) {
    const par = await resolveParent(ctx, p, pid);
    let parentId = par.id;
    if (par.isNew) {
      bump(c, 'people_new');
      if (ctx.dry) created.push(`ent:${p.ek}`);
      else parentId = await createPerson(ctx, { first_name: p.first_name, last_name: p.last_name, gender: null, birth_date: null }, false);
      for (const s of par.variants) await suggest(ctx, c, s, parentId, 'contact_name_variant');
    } else bump(c, 'people_matched');
    if (!par.virtual) await attachContacts(ctx, parentId, p, c);
    // relationship (player -> parent). Any earlier row of the same pair, open or ended, means: do not make another.
    const rel = pid && parentId ? (await ctx.q.query(`SELECT id FROM person_relationships WHERE player_id = $1 AND contact_id = $2 AND relation = 'parent' LIMIT 1`, [pid, parentId])).rows[0] : undefined;
    if (!rel) {
      bump(c, 'relationships_added');
      if (!ctx.dry) {
        await touchPerson(ctx.q, pid!, ctx.actor, 'Player');
        const { rows } = await ctx.q.query(
          `INSERT INTO person_relationships (player_id, contact_id, relation, started_on, set_by, source) VALUES ($1, $2, 'parent', $3, $4, 'csv') RETURNING id`, [pid, parentId, ctx.day, ctx.actor]);
        await writeAudit(ctx.q, { entity: 'relationship', entity_id: rows[0].id, person_id: pid, action: 'create', actor: ctx.actor, changes: { contact_id: [null, parentId], relation: [null, 'parent'], run_id: [null, ctx.run.id] } });
      }
    }
  }
  return { outcome: isNew ? 'new' : 'matched', counts: c, warnings, person_id: personId ?? undefined, created };
}

/** The id of a season by name. (The audit table's entity list has no 'season' and DSQL cannot change it, so a new season is logged as 'import' with the season id.)  A new one is made on apply (dry run: counted once, id unknown). Returns null in a dry run for a season not made yet. */
async function ensureSeason(ctx: Ctx, c: Record<string, number>, spec: SeasonSpec, created: string[]): Promise<string | null> {
  const find = async () => (await ctx.q.query(`SELECT id FROM seasons WHERE name = $1`, [spec.name])).rows[0]?.id as string | undefined;
  const have = await find();
  if (have) return have;
  const key = `season:${spec.name}`;
  if (ctx.dry) {
    if (!ctx.virtual.has(key)) { bump(c, 'seasons_new'); created.push(key); }
    return null;
  }
  const ins = await ctx.q.query(`INSERT INTO seasons (name, year, term, starts_on, ends_on, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6) ON CONFLICT (name) DO NOTHING RETURNING id`, [spec.name, spec.year, spec.term, spec.starts_on, spec.ends_on, ctx.actor]);
  if (!ins.rows[0]) return (await find())!;
  bump(c, 'seasons_new');
  await writeAudit(ctx.q, { entity: 'import', entity_id: ins.rows[0].id, person_id: null, action: 'create', actor: ctx.actor, changes: { season_created: [null, true], name: [null, spec.name], year: [null, spec.year], term: [null, spec.term], starts_on: [null, spec.starts_on], ends_on: [null, spec.ends_on], run_id: [null, ctx.run.id] } });
  return ins.rows[0].id;
}

// ---- one team row ----------------------------------------------------------------------------------------------
export async function processTeam(ctx: Ctx, t: TeamRow): Promise<RowResult> {
  const { q } = ctx;
  const c: Record<string, number> = {};
  const warnings: Issue[] = [];
  const created: string[] = [];
  const attrs = { name: t.name, age: t.age, gender: t.gender, level: t.level, gotsoccer_id: t.gotsoccer_id };
  // Which season: the one chosen for the whole run, or read from the team (season-infer.ts). Inferred seasons are made when they are first needed.
  let seasonId = ctx.run.season_id as string | null;
  let seasonName: string | null = null;
  if (isInfer(ctx)) {
    const spec = inferSeason(t, ctx.day, assumedTermOf(ctx.run.season_mode));
    seasonName = spec.name;
    bump(c, `season:${spec.name}`);
    if (spec.unknown) bump(c, 'teams_unknown_season');
    if (spec.year_only) bump(c, `season_year_only:${spec.year_only}`);
    seasonId = await ensureSeason(ctx, c, spec, created);
  }
  const TEAM_SEL = `SELECT id, season_id, status, name, created_by FROM teams`;
  let team = seasonId ? (await q.query(`${TEAM_SEL} WHERE season_id = $1 AND gotsport_team_id = $2`, [seasonId, t.gs_team_id])).rows[0] : undefined;
  let outcome: RowResult['outcome'] = 'matched';
  if (!team && isInfer(ctx)) {
    // Filed in another season earlier (for example everything went into one season at the first import): move it, with its roster rows.
    // Teams a person made by hand are left where they are.
    const other = (await q.query(`${TEAM_SEL} WHERE gotsport_team_id = $1 ORDER BY created_at, id LIMIT 1`, [t.gs_team_id])).rows[0];
    if (other && !String(other.created_by ?? '').startsWith('gotsport:')) team = other;
    else if (other) {
      const rosterRows = Number((await q.query(`SELECT COUNT(*)::int AS n FROM roster_memberships WHERE team_id = $1`, [other.id])).rows[0].n);
      bump(c, 'teams_refiled'); bump(c, 'roster_refiled', rosterRows);
      team = other;
      if (!ctx.dry) {
        const clash = (await q.query(`SELECT id FROM teams WHERE season_id = $1 AND name = $2 AND id <> $3`, [seasonId, other.name, other.id])).rows[0];
        const name = clash ? `${other.name} (${t.gs_team_id})` : other.name;
        await q.query(`UPDATE teams SET season_id = $2, name = $3, updated_at = NOW() WHERE id = $1`, [other.id, seasonId, name]);
        await q.query(`UPDATE roster_memberships SET season_id = $2 WHERE team_id = $1`, [other.id, seasonId]);
        team = { ...other, season_id: seasonId, name };
        await writeAudit(q, { entity: 'team', entity_id: other.id, person_id: null, action: 'update', actor: ctx.actor,
          changes: { season_id: [other.season_id, seasonId], season: [null, seasonName], name: [other.name, name], roster_rows_moved: [null, rosterRows], run_id: [null, ctx.run.id] } });
        const { rows: moved } = await q.query(`SELECT id, person_id FROM roster_memberships WHERE team_id = $1`, [other.id]);
        for (const m of moved) await writeAudit(q, { entity: 'roster', entity_id: m.id, person_id: m.person_id, action: 'update', actor: ctx.actor, changes: { season_id: [other.season_id, seasonId], run_id: [null, ctx.run.id] } });
      }
    }
  }
  if (!team) {
    outcome = 'new';
    bump(c, 'teams_new'); bump(c, 'rows_new');
    if (!ctx.dry) {
      const clash = (await q.query(`SELECT id FROM teams WHERE season_id = $1 AND name = $2`, [seasonId, t.name])).rows[0];
      const name = clash ? `${t.name} (${t.gs_team_id})` : t.name;
      const ins = await q.query(
        `INSERT INTO teams (season_id, name, age_group, gotsport_team_id, gotsoccer_team_id, gender, level, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, season_id, status, name`,
        [seasonId, name, t.age, t.gs_team_id, t.gotsoccer_id, t.gender, t.level, ctx.actor]);
      team = ins.rows[0];
      await writeAudit(q, { entity: 'team', entity_id: team.id, person_id: null, action: 'create', actor: ctx.actor, changes: { gotsport_team_id: [null, t.gs_team_id], run_id: [null, ctx.run.id] } });
      await q.query(`INSERT INTO gs_team_versions (team_id, attrs, valid_from, run_id) VALUES ($1, $2, $3, $4)`, [team.id, JSON.stringify(attrs), ctx.day, ctx.run.id]);
    }
  } else {
    bump(c, 'teams_matched'); bump(c, 'rows_matched');
    const cur = (await q.query(`SELECT id, attrs FROM gs_team_versions WHERE team_id = $1 AND valid_to IS NULL LIMIT 1`, [team.id])).rows[0];
    if (!cur || Object.keys(attrs).some((k) => (cur.attrs[k] ?? null) !== (attrs as any)[k])) {
      bump(c, 'teams_changed');
      if (!ctx.dry) {
        if (cur) await q.query(`UPDATE gs_team_versions SET valid_to = $2 WHERE id = $1`, [cur.id, ctx.day]);
        await q.query(`INSERT INTO gs_team_versions (team_id, attrs, valid_from, run_id) VALUES ($1, $2, $3, $4)`, [team.id, JSON.stringify(attrs), ctx.day, ctx.run.id]);
        await q.query(`UPDATE teams SET age_group = $2, gotsoccer_team_id = $3, gender = $4, level = $5, updated_at = NOW() WHERE id = $1`, [team.id, t.age, t.gotsoccer_id, t.gender, t.level]);
        await writeAudit(q, { entity: 'team', entity_id: team.id, person_id: null, action: 'update', actor: ctx.actor, changes: { attrs: [cur?.attrs ?? null, attrs], run_id: [null, ctx.run.id] } });
      }
    }
  }

  // staff: found by email (then phone) among people already imported, never created from the teams file
  const wanted: { personId: string; role: string }[] = [];
  for (const s of t.staff) {
    let who: any;
    for (const [channel, v] of [['email', s.email], ['sms', s.phone]] as const) {
      if (!v || who) continue;
      const { rows } = await q.query(
        `SELECT pe.id, pe.last_name, EXISTS (SELECT 1 FROM gs_person_ids g WHERE g.person_id = pe.id AND g.kind = 'coach') AS is_coach, pe.created_at
           FROM contact_points k JOIN person_contact_points pc ON pc.contact_point_id = k.id AND pc.removed_at IS NULL JOIN people pe ON pe.id = pc.person_id
          WHERE k.channel = $1 AND k.address_norm = $2 AND pe.status IN ('active', 'inactive') ORDER BY is_coach DESC, pe.created_at, pe.id`, [channel, v]);
      who = rows.find((r) => norm(s.name).split(' ').includes(norm(r.last_name)));
    }
    if (!who) { bump(c, 'staff_not_found'); warnings.push({ code: 'STAFF_NOT_FOUND', message: `${s.role}: not found among imported people. Import the coaches file first.` }); continue; }
    wanted.push({ personId: who.id, role: s.role });
  }
  const open = team ? (await q.query(`SELECT id, person_id, role, source FROM roster_memberships WHERE team_id = $1 AND ended_on IS NULL AND role IN ('coach', 'assistant_coach', 'manager')`, [team.id])).rows : [];
  const seen = new Set<string>();
  for (const w of wanted) {
    const k = `${w.personId}|${w.role}`;
    if (seen.has(k) || open.some((m) => m.person_id === w.personId && m.role === w.role)) continue;
    seen.add(k);
    bump(c, 'coach_links_added');
    if (ctx.dry) continue;
    const person = await touchPerson(q, w.personId, ctx.actor);
    const row = await addMembership(q, ctx.actor, { team, person, role: w.role as any, started_on: ctx.day });
    await q.query(`UPDATE roster_memberships SET source = 'gotsport' WHERE id = $1`, [row.id]);
  }
  for (const m of open) {
    if (m.source !== 'gotsport' || wanted.some((w) => w.personId === m.person_id && w.role === m.role)) continue;
    bump(c, 'coach_links_ended');
    if (!ctx.dry) await endMembership(q, ctx.actor, m.id, ctx.day);
  }
  return { outcome, counts: c, warnings, created };
}

export const isRowFailure = (e: unknown): string => (e instanceof HttpError ? `${e.code}: ${e.message}`.slice(0, 200) : `ROW_FAILED: ${(e as any)?.code ?? 'database error'}`);
