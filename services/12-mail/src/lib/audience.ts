// The audience resolver (data model v3, section 5): "who gets this mail?", one row per ADDRESS.
//
//   resolveAudience(q, spec, deps)  loads subjects and candidate addresses with plain joins (no CTEs, no window functions,
//                                   no partial indexes: it runs unchanged on Aurora DSQL), then calls the pure part.
//   groupByAddress / finishAudience are PURE: rows in, rows out. They hold every rule that is not a join.
//
// Words used here:
//   subject      the person a mail is about or for (a player on a team, a coach, a group member).
//   deliver_to   contacts = the addresses in player_recipients of each subject player (parents, guardians, the player's own).
//                subjects = the subject's own addresses (all coaches, players 18 and over).
//                both     = the two, merged. An address that appears twice is still one row.
//   as_of        the day the roster, relationships and links are read for. Default today. Never in the future.
//
// Suppression is NOT decided here: the resolver asks the Suppressions interface (audience-suppression.ts, M5 fills it).
import { badRequest, unprocessable } from './errors.js';
import type { Queryable } from './db.js';
import { ROLES, seasonsOn } from './roster.js';
import { uuid } from './ids.js';
import { bodyObject, date, oneOf, onlyKeys, text } from './validate.js';
import type { Purpose, Suppressions } from './audience-suppression.js';

export const DELIVER_TO = ['contacts', 'subjects', 'both'] as const;
export type DeliverTo = (typeof DELIVER_TO)[number];
export const WINDOWS = ['on_date', 'any_time_in_season'] as const;
export const RELATIONS = ['parent', 'step_parent', 'guardian', 'grandparent', 'sibling', 'other'] as const;
const PERSON_STATUSES = ['active', 'inactive'] as const;
/** v1 sends email only (SMS is not enabled), but every row carries its channel. */
export const ENABLED_CHANNELS = ['email'] as const;
const ID_CHUNK = 500;
const MAX_SUBJECTS = 20000; // shortcut: one audience reads at most this many people; raise with paging if the club outgrows it.

export interface Rule {
  team_id?: string;
  season_id?: string;
  age_group?: string;
  role?: (typeof ROLES)[number];
  is_player?: boolean;
  birth_year?: { from?: number; to?: number };
  person_status?: (typeof PERSON_STATUSES)[number];
  relation?: (typeof RELATIONS)[number][];
  group_id?: string;
  as_of?: string;
  /** on_date (default): on the roster on as_of. any_time_in_season: on it at any time in the season, even if they left. */
  window?: (typeof WINDOWS)[number];
}
export const RULE_FIELDS = ['team_id', 'season_id', 'age_group', 'role', 'is_player', 'birth_year', 'person_status', 'relation', 'group_id', 'as_of', 'window'];

/** Checks a segment rule. Unknown fields are refused. A saved segment passes allowAsOf = false: the day is chosen at send time. */
export function parseRule(raw: unknown, opts: { allowAsOf?: boolean } = {}): Rule {
  const b = bodyObject(raw ?? {});
  onlyKeys(b, opts.allowAsOf === false ? RULE_FIELDS.filter((f) => f !== 'as_of') : RULE_FIELDS);
  const r: Rule = {};
  if (b.team_id != null) r.team_id = uuid(b.team_id, 'team_id');
  if (b.season_id != null) r.season_id = uuid(b.season_id, 'season_id');
  if (b.group_id != null) r.group_id = uuid(b.group_id, 'group_id');
  const age = text(b.age_group, 'age_group', { max: 40 });
  if (age) r.age_group = age;
  if (b.role != null) r.role = oneOf(b.role, 'role', ROLES);
  if (b.is_player != null) {
    if (typeof b.is_player !== 'boolean') throw badRequest('is_player must be true or false');
    r.is_player = b.is_player;
  }
  if (b.person_status != null) r.person_status = oneOf(b.person_status, 'person_status', PERSON_STATUSES);
  if (b.window != null) r.window = oneOf(b.window, 'window', WINDOWS);
  if (b.as_of != null) r.as_of = date(b.as_of, 'as_of');
  if (b.birth_year != null) {
    const v: any = b.birth_year;
    const range = typeof v === 'number' ? { from: v, to: v } : v;
    if (!range || typeof range !== 'object' || Array.isArray(range)) throw badRequest('birth_year must be a year or { from, to }');
    onlyKeys(range, ['from', 'to']);
    const year = (x: unknown, n: string) => {
      if (x === undefined || x === null) return undefined;
      if (typeof x !== 'number' || !Number.isInteger(x) || x < 1900 || x > 2100) throw badRequest(`birth_year.${n} must be a year from 1900 to 2100`);
      return x;
    };
    const from = year(range.from, 'from');
    const to = year(range.to, 'to');
    if (from === undefined && to === undefined) throw badRequest('birth_year needs from, to, or both');
    if (from !== undefined && to !== undefined && from > to) throw badRequest('birth_year.from is after birth_year.to');
    r.birth_year = { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
  }
  if (b.relation != null) {
    const list = Array.isArray(b.relation) ? b.relation : [b.relation];
    if (!list.length || list.length > RELATIONS.length) throw badRequest('relation must be one relation or a short list');
    r.relation = [...new Set(list.map((x) => oneOf(x, 'relation', RELATIONS, { required: true })!))];
  }
  return r;
}

export interface AudienceSpec {
  deliver_to: DeliverTo;
  rule: Rule;
  /** marketing is stopped by more suppressions than guaranteed. Default marketing, the stricter. */
  type?: Purpose;
  channels?: string[];
  /** The clock's today (YYYY-MM-DD). Passed in so the resolver itself never reads the clock. */
  today: string;
}

/** One row of "this address gets mail for this reason", before grouping. The shape the SQL returns. */
export interface Candidate {
  channel: string;
  address_norm: string;
  address: string;
  owner_id: string;
  owner_first: string;
  /** The subject the row came from (the player for a contact link, the person for their own address). */
  subject_id: string;
  /** The player the mail is about. null when the subject is not a player (a coach's own address). */
  player_id: string | null;
  player_first: string | null;
  /** player_recipients.id. null for a subject's own address that no link points at. */
  link_id: string | null;
}

export interface Subject { id: string; first_name: string; last_name: string; birth_year: number | null; is_player: boolean }

/** The data a mail_recipient_players row needs (v3 3.10). recipient_id is added when the send freezes the audience. */
export interface AudiencePlayer { player_id: string; first_name: string; link_id: string | null; person_id: string }

export interface AudienceAddress {
  channel: string;
  address_norm: string;
  address: string;
  /** The greeting person: set when every row of the address has the same owner. null = the template says "there". */
  greeting_person_id: string | null;
  first_name: string | null;
  owner_ids: string[];
  subject_ids: string[];
  players: AudiencePlayer[];
}

export interface SkippedAddress { channel: string; address_norm: string; reason: string; subject_ids: string[]; player_ids: string[] }
export interface SubjectNote { person_id: string; first_name: string; last_name: string }

export interface AudienceResult {
  as_of: string;
  deliver_to: DeliverTo;
  type: Purpose;
  channels: string[];
  seasons: { id: string; name: string }[];
  off_season: boolean;
  /** false while the stub is in use: nobody has looked at bounces and opt-outs. Do not send on such a result. */
  suppression_checked: boolean;
  addresses: AudienceAddress[];
  skipped: SkippedAddress[];
  /** Subjects with no usable address at all (v3 5.4 step 5). */
  no_reachable_address: SubjectNote[];
  /** Subjects that have addresses, and every one of them is skipped (bounced, unsubscribed). */
  only_suppressed: (SubjectNote & { reasons: string[] })[];
  /** Birth-year audiences: subjects left out because they have no birth year. */
  no_birth_year: SubjectNote[];
  counts: {
    subjects: number;
    addresses_to_mail: number;
    addresses_skipped: number;
    skipped_by_reason: Record<string, number>;
    players_reached: number;
    no_reachable_address: number;
    only_suppressed: number;
    no_birth_year: number;
  };
  warnings: { code: string; message: string }[];
  empty: boolean;
}

// ---------------------------------------------------------------- pure part

/**
 * v3 5.4 steps 1 to 3. Rows become one entry per (channel, address_norm). Each entry lists each player once,
 * and has a greeting person only when all its rows have the same owner. Output order is stable (by address).
 */
export function groupByAddress(rows: readonly Candidate[]): AudienceAddress[] {
  const byKey = new Map<string, Candidate[]>();
  for (const r of rows) {
    const k = `${r.channel}\u0000${r.address_norm}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(r);
  }
  const out: AudienceAddress[] = [];
  for (const group of byKey.values()) {
    // A row with a link wins over the same player without one, then a stable order.
    const sorted = [...group].sort((a, b) => Number(a.link_id === null) - Number(b.link_id === null) || (a.link_id ?? '').localeCompare(b.link_id ?? '') || a.owner_id.localeCompare(b.owner_id));
    const owners = [...new Set(sorted.map((r) => r.owner_id))].sort();
    const players = new Map<string, AudiencePlayer>();
    for (const r of sorted) {
      if (r.player_id && !players.has(r.player_id)) players.set(r.player_id, { player_id: r.player_id, first_name: r.player_first ?? '', link_id: r.link_id, person_id: r.owner_id });
    }
    out.push({
      channel: sorted[0].channel,
      address_norm: sorted[0].address_norm,
      address: sorted[0].address,
      greeting_person_id: owners.length === 1 ? owners[0] : null,
      first_name: owners.length === 1 ? sorted[0].owner_first : null,
      owner_ids: owners,
      subject_ids: [...new Set(sorted.map((r) => r.subject_id))].sort(),
      players: [...players.values()].sort((a, b) => a.first_name.localeCompare(b.first_name) || a.player_id.localeCompare(b.player_id)),
    });
  }
  return out.sort((a, b) => a.channel.localeCompare(b.channel) || a.address_norm.localeCompare(b.address_norm));
}

/** v3 5.4 steps 4 to 6: apply the skip answers and build the lists and numbers the review screen shows. */
export function finishAudience(
  subjects: readonly Subject[],
  grouped: readonly AudienceAddress[],
  skipReasons: ReadonlyMap<string, string>,
  noBirthYear: readonly Subject[] = []
): Pick<AudienceResult, 'addresses' | 'skipped' | 'no_reachable_address' | 'only_suppressed' | 'no_birth_year' | 'counts'> {
  const key = (a: { channel: string; address_norm: string }) => `${a.channel}\u0000${a.address_norm}`;
  const addresses = grouped.filter((a) => !skipReasons.has(key(a)));
  const skipped: SkippedAddress[] = grouped.filter((a) => skipReasons.has(key(a))).map((a) => ({
    channel: a.channel, address_norm: a.address_norm, reason: skipReasons.get(key(a))!, subject_ids: a.subject_ids,
    player_ids: a.players.map((p) => p.player_id),
  }));
  const note = (s: Subject): SubjectNote => ({ person_id: s.id, first_name: s.first_name, last_name: s.last_name });
  const withAddress = new Set(grouped.flatMap((a) => a.subject_ids));
  const reached = new Set(addresses.flatMap((a) => a.subject_ids));
  const no_reachable_address = subjects.filter((s) => !withAddress.has(s.id)).map(note);
  const only_suppressed = subjects.filter((s) => withAddress.has(s.id) && !reached.has(s.id)).map((s) => ({
    ...note(s),
    reasons: [...new Set(skipped.filter((k) => k.subject_ids.includes(s.id)).map((k) => k.reason))].sort(),
  }));
  const skipped_by_reason: Record<string, number> = {};
  for (const k of skipped) skipped_by_reason[k.reason] = (skipped_by_reason[k.reason] ?? 0) + 1;
  return {
    addresses, skipped, no_reachable_address, only_suppressed, no_birth_year: noBirthYear.map(note),
    counts: {
      subjects: subjects.length,
      addresses_to_mail: addresses.length,
      addresses_skipped: skipped.length,
      skipped_by_reason,
      players_reached: subjects.filter((s) => reached.has(s.id)).length,
      no_reachable_address: no_reachable_address.length,
      only_suppressed: only_suppressed.length,
      no_birth_year: noBirthYear.length,
    },
  };
}

// ---------------------------------------------------------------- SQL part (plain joins)

/** Builds "$n" placeholders for a growing parameter list. */
function params() {
  const list: unknown[] = [];
  return { list, p: (v: unknown) => { list.push(v); return `$${list.length}`; } };
}

/** Who the audience is about. Birth year and the "is a player" default are decided here, the rest in code. */
export async function loadSubjects(q: Queryable, spec: AudienceSpec, ctx: Context): Promise<Subject[]> {
  const { rule } = spec;
  const { list, p } = params();
  const joins: string[] = [];
  const where: string[] = [`p.status = ${p(rule.person_status ?? 'active')}`];
  if (ctx.rosterFilter) {
    const role = rule.role ?? 'player';
    joins.push(`JOIN roster_memberships rm ON rm.person_id = p.id AND rm.role = ${p(role)}`);
    if (rule.team_id) where.push(`rm.team_id = ${p(rule.team_id)}`);
    if (rule.age_group) {
      joins.push('JOIN teams t ON t.id = rm.team_id');
      where.push(`t.age_group = ${p(rule.age_group)}`);
    }
    if (ctx.window === 'any_time_in_season') {
      // On the roster at any time in the season: the row overlaps the season, even if the person left in March.
      where.push(`rm.season_id = ANY(${p(ctx.seasonIds)}::uuid[])`);
      where.push(`rm.started_on <= ${p(ctx.seasonEnd)}::date AND (rm.ended_on IS NULL OR rm.ended_on >= ${p(ctx.seasonStart)}::date)`);
    } else {
      if (rule.season_id) where.push(`rm.season_id = ${p(rule.season_id)}`);
      where.push(`rm.started_on <= ${p(ctx.asOf)}::date AND (rm.ended_on IS NULL OR rm.ended_on >= ${p(ctx.asOf)}::date)`);
    }
  }
  if (rule.group_id) joins.push(`JOIN mail_group_members gm ON gm.person_id = p.id AND gm.group_id = ${p(rule.group_id)}`);
  if (rule.is_player !== undefined) where.push(`p.is_player = ${p(rule.is_player)}`);
  else if (!ctx.rosterFilter && !rule.group_id && spec.deliver_to !== 'subjects') where.push('p.is_player = true'); // "guardians of players born 2015-16" (5.3)
  const { rows } = await q.query(
    `SELECT DISTINCT p.id, p.first_name, p.last_name, p.birth_year, p.is_player FROM people p ${joins.join(' ')}
     WHERE ${where.join(' AND ')} ORDER BY p.last_name, p.first_name, p.id LIMIT ${MAX_SUBJECTS + 1}`,
    list
  );
  if (rows.length > MAX_SUBJECTS) throw unprocessable('AUDIENCE_TOO_LARGE', `The audience has more than ${MAX_SUBJECTS} people. Narrow the rule.`);
  return rows;
}

/** v3 5.2 as written: the addresses of the contacts of each subject player on as_of. relation_filter = only those relations. */
export const CONTACTS_SQL = `
SELECT ea.channel, ea.address_norm, ea.address,
       pl.id AS player_id, pl.first_name AS player_first,
       owner.id AS owner_id, owner.first_name AS owner_first,
       rc.id AS link_id
FROM people pl
JOIN player_recipients rc ON rc.player_id = pl.id
                         AND rc.started_on <= $2::date
                         AND (rc.ended_on IS NULL OR rc.ended_on >= $2::date)
JOIN person_contact_points pe ON pe.id = rc.person_contact_point_id AND pe.removed_at IS NULL
JOIN people owner ON owner.id = pe.person_id AND owner.status = 'active'
JOIN contact_points ea ON ea.id = pe.contact_point_id
LEFT JOIN person_relationships rel ON rel.id = rc.relationship_id
WHERE pl.id = ANY($1::uuid[])
  AND ea.channel = ANY($3::text[])
  AND (   (rc.relationship_id IS NULL AND pe.person_id = pl.id AND $4::text[] IS NULL)
       OR (rel.player_id = pl.id AND rel.contact_id = pe.person_id
           AND rel.started_on <= $2::date AND (rel.ended_on IS NULL OR rel.ended_on >= $2::date)
           AND ($4::text[] IS NULL OR rel.relation = ANY($4::text[]))))`;

/** v3 5.5: the subjects' own addresses. */
export const SUBJECTS_SQL = `
SELECT ea.channel, ea.address_norm, ea.address,
       p.id AS subject_id, p.first_name AS subject_first, p.is_player
FROM people p
JOIN person_contact_points pe ON pe.person_id = p.id AND pe.removed_at IS NULL
JOIN contact_points ea ON ea.id = pe.contact_point_id
WHERE p.id = ANY($1::uuid[]) AND p.status = 'active' AND ea.channel = ANY($2::text[])`;

async function loadCandidates(q: Queryable, ids: string[], spec: AudienceSpec, asOf: string, channels: string[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const relation = spec.rule.relation?.length ? spec.rule.relation : null;
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    if (spec.deliver_to !== 'subjects') {
      const { rows } = await q.query(CONTACTS_SQL, [chunk, asOf, channels, relation]);
      for (const r of rows) out.push({ ...r, subject_id: r.player_id });
    }
    if (spec.deliver_to !== 'contacts') {
      const { rows } = await q.query(SUBJECTS_SQL, [chunk, channels]);
      for (const r of rows) {
        out.push({
          channel: r.channel, address_norm: r.address_norm, address: r.address, owner_id: r.subject_id, owner_first: r.subject_first,
          subject_id: r.subject_id, player_id: r.is_player ? r.subject_id : null, player_first: r.is_player ? r.subject_first : null, link_id: null,
        });
      }
    }
  }
  return out;
}

interface Context {
  asOf: string;
  rosterFilter: boolean;
  window: (typeof WINDOWS)[number];
  seasons: { id: string; name: string }[];
  seasonIds: string[];
  seasonStart: string;
  seasonEnd: string;
  offSeason: boolean;
  warnings: { code: string; message: string }[];
}

async function buildContext(q: Queryable, spec: AudienceSpec): Promise<Context> {
  const { rule } = spec;
  const asOf = rule.as_of ?? spec.today;
  // The resolver runs when a send starts. Days after today have no roster or links worth reading yet.
  if (asOf > spec.today) throw unprocessable('AS_OF_IN_FUTURE', `as_of ${asOf} is after today (${spec.today}). Pick today or an earlier day.`);
  if (spec.deliver_to === 'contacts' && rule.role && rule.role !== 'player') {
    throw unprocessable('ROLE_NEEDS_SUBJECTS', 'Contacts are the addresses linked to players. For another role use deliver_to subjects.');
  }
  const warnings: { code: string; message: string }[] = [];
  const rosterFilter = Boolean(rule.team_id || rule.season_id || rule.age_group || rule.role);
  const window = rule.window ?? 'on_date';

  let team: any = null;
  if (rule.team_id) {
    team = (await q.query('SELECT id, season_id FROM teams WHERE id = $1', [rule.team_id])).rows[0];
    if (!team) throw unprocessable('UNKNOWN_TEAM', 'team_id does not exist');
  }
  let season: any = null;
  const seasonId = rule.season_id ?? team?.season_id;
  if (seasonId) {
    season = (await q.query(`SELECT id, name, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on FROM seasons WHERE id = $1`, [seasonId])).rows[0];
    if (!season) throw unprocessable('UNKNOWN_SEASON', 'season_id does not exist');
    if (team && rule.season_id && team.season_id !== rule.season_id) throw unprocessable('TEAM_SEASON_MISMATCH', 'The team belongs to another season');
  }
  if (rule.group_id) {
    const g = (await q.query('SELECT id FROM mail_groups WHERE id = $1', [rule.group_id])).rows[0];
    if (!g) throw unprocessable('UNKNOWN_GROUP', 'group_id does not exist');
  }
  let seasons = season ? [season] : [];
  let offSeason = false;
  if (rosterFilter && window === 'any_time_in_season' && !season) {
    const on = await seasonsOn(q, asOf);
    seasons = on.seasons;
    offSeason = on.off_season;
    if (!seasons.length) throw unprocessable('NO_SEASON', 'There is no season to use. Add a season, or pick the roster on a date instead.');
    if (offSeason) warnings.push({ code: 'OFF_SEASON', message: `No season contains ${asOf}. Using the season that ended last: ${seasons[0].name}.` });
  }
  if (rosterFilter && window === 'on_date' && season && (asOf < season.starts_on || asOf > season.ends_on)) {
    warnings.push({ code: 'AS_OF_OUTSIDE_SEASON', message: `${asOf} is outside ${season.name} (${season.starts_on} to ${season.ends_on}).` });
  }
  const starts = seasons.map((s) => s.starts_on).sort();
  const ends = seasons.map((s) => s.ends_on).sort();
  return {
    asOf, rosterFilter, window, seasons: seasons.map((s) => ({ id: s.id, name: s.name })), seasonIds: seasons.map((s) => s.id),
    seasonStart: starts[0] ?? asOf, seasonEnd: ends[ends.length - 1] ?? asOf, offSeason, warnings,
  };
}

/** Resolves an audience. Throws HttpError 422 for a rule that cannot work (future day, unknown id, no season). */
export async function resolveAudience(q: Queryable, spec: AudienceSpec, deps: { suppressions: Suppressions }): Promise<AudienceResult> {
  const channels = spec.channels?.length ? [...new Set(spec.channels)] : [...ENABLED_CHANNELS];
  for (const c of channels) if (!(ENABLED_CHANNELS as readonly string[]).includes(c)) throw unprocessable('CHANNEL_NOT_ENABLED', `Channel ${c} is not enabled`);
  const type: Purpose = spec.type ?? 'marketing';
  const ctx = await buildContext(q, spec);

  let subjects = await loadSubjects(q, spec, ctx);
  const by = spec.rule.birth_year;
  let noBirthYear: Subject[] = [];
  if (by) {
    // Left out and counted, never guessed (v3 5.3).
    noBirthYear = subjects.filter((s) => s.birth_year === null);
    subjects = subjects.filter((s) => s.birth_year !== null && (by.from === undefined || s.birth_year >= by.from) && (by.to === undefined || s.birth_year <= by.to));
  }

  const grouped = groupByAddress(await loadCandidates(q, subjects.map((s) => s.id), spec, ctx.asOf, channels));
  const sup = deps.suppressions;
  await sup.prefetch?.(grouped.map((a) => ({ channel: a.channel, address_norm: a.address_norm })));
  const reasons = new Map<string, string>();
  for (const a of grouped) {
    const why = await sup.isSuppressed(a.channel, a.address_norm, type);
    if (why) reasons.set(`${a.channel}\u0000${a.address_norm}`, why);
  }
  const fin = finishAudience(subjects, grouped, reasons, noBirthYear);

  const warnings = [...ctx.warnings];
  if (!subjects.length) warnings.push({ code: 'EMPTY_AUDIENCE', message: 'The rule matches nobody. Check the team, the day and the filters.' });
  else if (!fin.addresses.length) warnings.push({ code: 'NO_ADDRESSES', message: 'The rule matches people, but none has an address that can be mailed.' });
  return {
    as_of: ctx.asOf, deliver_to: spec.deliver_to, type, channels, seasons: ctx.seasons, off_season: ctx.offSeason,
    suppression_checked: sup.checked, ...fin, warnings, empty: !fin.addresses.length,
  };
}
