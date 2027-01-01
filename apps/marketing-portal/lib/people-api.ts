// The People area (mail module M8): types, the API calls to /mail/v1 and the plain words. Pure helpers live here so they test in node;
// the screens are in components/people/. The API is services/12-mail (people, teams, groups, imports, suppression).

import { ApiError, type Api } from './api';
import type { PeopleTableAnswer } from './people-table';

const P = '/mail/v1';
const enc = encodeURIComponent;

export type Gender = 'female' | 'male';
export type PersonStatus = 'active' | 'inactive' | 'archived' | 'deceased' | 'merged';
export interface Person {
  id: string; first_name: string; last_name: string; aka: string[]; birth_year: number | null; is_player: boolean; status: PersonStatus;
  merged_into_id: string | null; channel_mode: 'all' | 'best'; source: string; notes: string | null; gender?: Gender | null;
  created_by: string | null; created_at: string; updated_by: string | null; updated_at: string;
}
export type AddressState = 'verified' | 'unverified' | 'removed' | 'bounced' | 'complained' | 'blocked' | 'opted_out';
export interface Address {
  id: string; person_id: string; contact_point_id: string; label: string; priority: number; is_primary: boolean; added_by: string | null; added_at: string;
  removed_at: string | null; removed_reason: string | null; address: string; verified_at: string | null; state: AddressState; shared: boolean; shared_with_count: number;
}
/** A postal (physical) address. A club record: it is never used to send anything. */
export interface PostalAddress {
  id: string; person_id: string; kind: 'home' | 'mailing' | 'other'; line1: string; line2: string | null; city: string; region: string | null; postal_code: string | null; country: string;
  created_by: string | null; created_at: string; updated_by: string | null; updated_at: string; removed_at: string | null; removed_reason: string | null;
}
export interface Relationship {
  id: string; player_id: string; contact_id: string; relation: string; relation_note: string | null; started_on: string; ended_on: string | null;
  end_reason: string | null; set_by: string | null; set_at: string; ended_by: string | null; source: string;
}
export interface Recipient { id: string; player_id: string; person_contact_point_id: string; relationship_id: string | null; started_on: string; ended_on: string | null; set_by: string | null }
/** One mail link of a player with its address and owner (GET /players/:id/recipients). */
export interface RecipientRow extends Recipient { owner_id: string; address: string; address_removed_at: string | null; relation: string | null }
export interface PersonDetail extends Person { addresses: Address[]; phones?: Address[]; postal_addresses?: PostalAddress[]; relationships: { as_player: Relationship[]; as_contact: Relationship[] }; recipients: Recipient[] }
export interface AuditRow { id: string; entity: string; entity_id: string; action: string; changes: Record<string, unknown>; actor: string | null; at: string }
export interface Season { id: string; name: string; starts_on: string; ends_on: string }
export interface Team { id: string; season_id: string; name: string; age_group: string | null; status: 'active' | 'archived'; carried_from_team_id: string | null }
export interface RosterRow {
  id: string; season_id: string; team_id: string; person_id: string; role: string; started_on: string; ended_on: string | null; note: string | null;
  team_name?: string; age_group?: string | null; season_name?: string; first_name?: string; last_name?: string; person_status?: string;
}
export interface CopySkip { person_id: string; role: string; reason: string }
export interface CopyResult { data: RosterRow[]; skipped: CopySkip[]; as_of: string; started_on: string; dry_run: boolean }
export type DeliverTo = 'contacts' | 'subjects' | 'both';
export interface Group { id: string; name: string; description: string | null; deliver_to: DeliverTo; archived: boolean; member_count?: number }
export interface GroupMember { person_id: string; first_name: string; last_name: string; status: string; is_player: boolean }
export interface Rule { team_id?: string; season_id?: string; age_group?: string; role?: string; is_player?: boolean; group_id?: string }
export interface Segment { id: string; name: string; description: string | null; deliver_to: DeliverTo; rule: Rule; archived: boolean }
export interface AudienceCounts { [k: string]: number }
export interface AudiencePreview {
  counts: AudienceCounts; empty: boolean; warnings: string[]; suppression_checked: boolean; as_of: string;
  sample: { address: string; first_name: string | null; player_first_names: string[] }[];
  no_reachable_address: { total: number }; only_suppressed: { total: number }; no_birth_year: { total: number };
}
export interface ImportRow { id: string; filename: string; status: string; row_count: number; planned_counts: Record<string, number> | null; applied_counts: Record<string, number>; uploaded_at: string; undone_at?: string | null; last_error: string | null }
export interface Candidate { kind: 'existing' | 'row'; person_id?: string; row_no?: number; name: string; birth_year: number | null; reason: 'same_address' | 'same_name' }
export interface ImportIssue { code: string; message: string }
export interface ImportPreview {
  import_id: string; status: string; plan_hash: string; counts: Record<string, number>; can_apply: boolean; blockers: string[]; not_checked: string[];
  players_without_address: { row_no: number; name: string }[];
  possible_duplicates: { row_no: number; ref: string; name: string; candidates: Candidate[] }[];
  rows: { row_no: number; name: string; status: string; errors: ImportIssue[]; warnings: ImportIssue[] }[];
  rows_with_issues: number;
}
export interface ApplyStep { import_id: string; status: string; done: boolean; applied_counts: Record<string, number>; planned_counts: Record<string, number> | null; matches_preview: boolean | null }
export type Decision = { row_no: number; action: 'new' | 'clear' } | { row_no: number; action: 'merge'; person_id?: string; merge_row?: number };

type List<T> = { data: T[]; limit?: number; offset?: number; total?: number };
export const qs = (o: Record<string, string | number | boolean | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export function peopleApi(api: Pick<Api, 'request'>) {
  const r = api.request;
  return {
    people: (f: Record<string, string | number | null | undefined>) => r<List<Person>>('GET', `${P}/people${qs(f)}`),
    peopleTable: (f: Record<string, string | number | null | undefined>) => r<PeopleTableAnswer>('GET', `${P}/people/table${qs(f)}`),
    person: (id: string) => r<{ data: PersonDetail }>('GET', `${P}/people/${enc(id)}`),
    createPerson: (b: object) => r<{ data: Person }>('POST', `${P}/people`, b),
    updatePerson: (id: string, b: object) => r<{ data: Person }>('PATCH', `${P}/people/${enc(id)}`, b),
    audit: (id: string, offset = 0) => r<List<AuditRow>>('GET', `${P}/people/${enc(id)}/audit${qs({ limit: 50, offset })}`),
    addAddress: (id: string, b: object) => r<{ data: Address }>('POST', `${P}/people/${enc(id)}/addresses`, b),
    removeAddress: (id: string, pcpId: string, reason: string) => r<unknown>('DELETE', `${P}/people/${enc(id)}/addresses/${enc(pcpId)}${qs({ reason })}`),
    addPhone: (id: string, b: { phone: string; label?: string }) => r<{ data: Address }>('POST', `${P}/people/${enc(id)}/phones`, b),
    removePhone: (id: string, pcpId: string, reason: string) => r<unknown>('DELETE', `${P}/people/${enc(id)}/phones/${enc(pcpId)}${qs({ reason })}`),
    addPostal: (id: string, b: object) => r<{ data: PostalAddress }>('POST', `${P}/people/${enc(id)}/postal-addresses`, b),
    updatePostal: (id: string, addrId: string, b: object) => r<{ data: PostalAddress }>('PATCH', `${P}/people/${enc(id)}/postal-addresses/${enc(addrId)}`, b),
    removePostal: (id: string, addrId: string, reason: string) => r<unknown>('DELETE', `${P}/people/${enc(id)}/postal-addresses/${enc(addrId)}${qs({ reason })}`),
    relationships: (f: { player_id?: string; contact_id?: string }) => r<List<Relationship>>('GET', `${P}/relationships${qs({ ...f, limit: 200 })}`),
    createRelationship: (b: object) => r<{ data: Relationship }>('POST', `${P}/relationships`, b),
    endRelationship: (id: string, end_reason: string) => r<{ data: Relationship }>('POST', `${P}/relationships/${enc(id)}/end`, { end_reason }),
    playerRecipients: (playerId: string) => r<List<RecipientRow>>('GET', `${P}/players/${enc(playerId)}/recipients?open=true`),
    addRecipient: (b: { player_id: string; person_contact_point_id: string; relationship_id?: string }) => r<{ data: Recipient }>('POST', `${P}/player-recipients`, b),
    endRecipient: (id: string) => r<unknown>('POST', `${P}/player-recipients/${enc(id)}/end`, {}),
    personRoster: (id: string) => r<List<RosterRow>>('GET', `${P}/people/${enc(id)}/roster`),

    seasons: () => r<List<Season>>('GET', `${P}/seasons?limit=200`),
    createSeason: (b: object) => r<{ data: Season }>('POST', `${P}/seasons`, b),
    updateSeason: (id: string, b: object) => r<{ data: Season }>('PATCH', `${P}/seasons/${enc(id)}`, b),
    teams: (f: { season_id?: string | null; status?: string | null } = {}) => r<List<Team>>('GET', `${P}/teams${qs({ ...f, limit: 200 })}`),
    team: (id: string) => r<{ data: Team }>('GET', `${P}/teams/${enc(id)}`),
    createTeam: (b: object) => r<{ data: Team }>('POST', `${P}/teams`, b),
    updateTeam: (id: string, b: object) => r<{ data: Team }>('PATCH', `${P}/teams/${enc(id)}`, b),
    teamRoster: (id: string, f: { on?: string | null; all?: boolean } = {}) => r<List<RosterRow>>('GET', `${P}/teams/${enc(id)}/roster${qs({ on: f.on, all: f.all, limit: 200 })}`),
    addToRoster: (teamId: string, b: object) => r<{ data: RosterRow }>('POST', `${P}/teams/${enc(teamId)}/roster`, b),
    endRoster: (id: string) => r<{ data: RosterRow }>('POST', `${P}/roster/${enc(id)}/end`, {}),
    copyRoster: (teamId: string, b: { from_team_id: string; dry_run: boolean }) => r<CopyResult>('POST', `${P}/teams/${enc(teamId)}/copy-roster`, b),

    groups: (all = false) => r<List<Group>>('GET', `${P}/groups${all ? '?archived=all&limit=500' : ''}`),
    deleteGroup: (id: string) => r<{ deleted: boolean }>('DELETE', `${P}/groups/${enc(id)}`),
    updateGroup: (id: string, b: object) => r<{ data: Group }>('PATCH', `${P}/groups/${enc(id)}`, b),
    updateSegment: (id: string, b: object) => r<{ data: Segment }>('PATCH', `${P}/segments/${enc(id)}`, b),
    createGroup: (b: object) => r<{ data: Group }>('POST', `${P}/groups`, b),
    groupMembers: (id: string) => r<List<GroupMember>>('GET', `${P}/groups/${enc(id)}/members`),
    addGroupMembers: (id: string, person_ids: string[]) => r<unknown>('POST', `${P}/groups/${enc(id)}/members`, { person_ids }),
    removeGroupMember: (id: string, personId: string) => r<unknown>('DELETE', `${P}/groups/${enc(id)}/members/${enc(personId)}`),
    segments: (all = false) => r<List<Segment>>('GET', `${P}/segments${all ? '?archived=all&limit=500' : ''}`),
    createSegment: (b: object) => r<{ data: Segment }>('POST', `${P}/segments`, b),
    preview: (b: object) => r<{ data: AudiencePreview }>('POST', `${P}/audience/preview`, b),

    imports: () => r<List<ImportRow>>('GET', `${P}/imports?limit=20`),
    importOne: (id: string) => r<{ data: ImportRow }>('GET', `${P}/imports/${enc(id)}`),
    importPreview: (id: string, all = false) => r<{ data: ImportPreview }>('GET', `${P}/imports/${enc(id)}/preview${qs({ all, limit: 100 })}`),
    resolve: (id: string, decisions: Decision[]) => r<{ data: ImportPreview }>('POST', `${P}/imports/${enc(id)}/resolve`, { decisions }),
    apply: (id: string, body: { plan_hash?: string; skip_error_rows?: boolean }) => r<{ data: ApplyStep }>('POST', `${P}/imports/${enc(id)}/apply`, body),
    undo: (id: string) => r<{ data: { done: boolean; status: string } }>('POST', `${P}/imports/${enc(id)}/undo`, {}),

    suppressionCount: () => r<{ total: number }>('GET', `${P}/suppressions?limit=1`),
  };
}
export type PeopleApi = ReturnType<typeof peopleApi>;

// ---- CSV upload and download. The shared client sends JSON only, so these two use fetch with the same token rule. ----

type GetToken = (forceRefresh?: boolean) => Promise<string | undefined>;
const NO_NET = 'No connection, or the server was busy. Check your network and try again.';

async function csvCall(url: string, init: RequestInit, getToken: GetToken, doFetch: typeof fetch): Promise<Response> {
  const token = await getToken();
  if (!token) throw new ApiError('Your sign-in has ended. Sign in again.', 401, 'SIGNED_OUT');
  const send = async (bearer: string): Promise<Response> => {
    try { return await doFetch(url, { ...init, headers: { ...(init.headers as object), Authorization: `Bearer ${bearer}` } }); } catch { throw new ApiError(NO_NET, 0, 'NETWORK'); }
  };
  let res = await send(token);
  if (res.status === 401) {
    // Renew once, quietly, and repeat once (a 401 means the API did nothing).
    const fresh = await getToken(true);
    if (fresh) res = await send(fresh);
  }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new ApiError(`${d.message ?? 'Something went wrong. Try again.'} (${res.status})`, res.status, d.code);
  }
  return res;
}

/** Sends the CSV text. Answers the new import and its summary preview. */
export async function uploadCsv(base: string, getToken: GetToken, filename: string, text: string, doFetch: typeof fetch = fetch): Promise<{ data: ImportRow; preview: ImportPreview }> {
  const res = await csvCall(`${base.replace(/\/$/, '')}${P}/imports${qs({ filename })}`, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: text }, getToken, doFetch);
  return res.json();
}

/** The errors and warnings file. Needs the token, so it is fetched and saved from the page, not linked. */
export async function fetchProblems(base: string, getToken: GetToken, id: string, doFetch: typeof fetch = fetch): Promise<Blob> {
  return (await csvCall(`${base.replace(/\/$/, '')}${P}/imports/${enc(id)}/problems.csv`, { method: 'GET' }, getToken, doFetch)).blob();
}

/** Calls apply until it says done (the API stops after about 20 s a call). First call carries the plan hash. */
export async function applyUntilDone(api: Pick<PeopleApi, 'apply'>, id: string, plan_hash: string, skip_error_rows: boolean, onStep: (s: ApplyStep, calls: number) => void, maxCalls = 200): Promise<ApplyStep> {
  let last = (await api.apply(id, { plan_hash, skip_error_rows })).data;
  let calls = 1;
  onStep(last, calls);
  while (!last.done && calls < maxCalls) {
    last = (await api.apply(id, {})).data;
    calls += 1;
    onStep(last, calls);
  }
  return last;
}

// ---- Plain words and small rules ----

/** True when the mail service does not answer yet (not deployed, no network, gateway 404 or 5xx). The page then says so and offers Try again. */
export function serviceDown(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504 || (e.status === 404 && !e.code);
}

export const DOWN_TEXT = 'The mail service is not switched on yet, so there is nothing to show. When it is, this page fills in by itself.';

export const fullName = (p: { first_name?: string | null; last_name?: string | null }) => `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || 'Unnamed';

export const ADDRESS_BADGE: Record<AddressState, { text: string; tone: 'ok' | 'warn' | 'bad' | 'plain' }> = {
  verified: { text: 'Verified', tone: 'ok' },
  unverified: { text: 'Not verified', tone: 'plain' },
  removed: { text: 'Removed', tone: 'plain' },
  bounced: { text: 'Bounced', tone: 'bad' },
  complained: { text: 'Marked as spam', tone: 'bad' },
  blocked: { text: 'Blocked by staff', tone: 'bad' },
  opted_out: { text: 'Opted out', tone: 'warn' },
};
export const addressBadge = (s: string) => ADDRESS_BADGE[s as AddressState] ?? { text: s, tone: 'plain' as const };

export const TABS = ['details', 'emails', 'phone', 'postal', 'relationships', 'links', 'roster', 'photos', 'audit'] as const;
export type Tab = (typeof TABS)[number];
export const TAB_LABEL: Record<Tab, string> = { details: 'Details', emails: 'Emails', phone: 'Phone', postal: 'Postal addresses', relationships: 'Relationships', links: 'Who gets email', roster: 'Roster history', photos: 'Photos', audit: 'Audit' };
export const parseTab = (v: string | null): Tab => ((TABS as readonly string[]).includes(v ?? '') ? (v as Tab) : 'details');

export const GENDER_FILTERS = ['all', 'female', 'male', 'none'] as const;
export type GenderFilter = (typeof GENDER_FILTERS)[number];
export const parseGender = (v: string | null): GenderFilter => ((GENDER_FILTERS as readonly string[]).includes(v ?? '') ? (v as GenderFilter) : 'all');
export const GENDER_LABEL: Record<string, string> = { female: 'Female', male: 'Male', none: 'Not recorded', all: 'Any' };

export const POSTAL_KINDS: [string, string][] = [['home', 'Home'], ['mailing', 'Mailing'], ['other', 'Other']];
export const POSTAL_REMOVE_REASONS: [string, string][] = [['changed', 'They moved'], ['not_theirs', 'Not their address'], ['requested', 'They asked'], ['data_fix', 'Fixing a mistake']];
export const PHONE_REMOVE_REASONS: [string, string][] = [['changed', 'They changed number'], ['not_theirs', 'Not their number'], ['requested', 'They asked'], ['data_fix', 'Fixing a mistake']];
export const PHONE_NOTE = 'Text messages are not enabled. Phone numbers are saved as club records only. Nothing is sent to them.';

/** True when the text is one phone number the API will accept (US with or without +1, or +country). Same rule as the API. */
export function phoneLooksValid(raw: string): boolean {
  const d = raw.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(d) || /^1?\d{10}$/.test(d);
}
export const emailLooksValid = (raw: string): boolean => /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/.test(raw.trim());

/** One line of a postal address, for lists. */
export const postalLine = (a: Pick<PostalAddress, 'line1' | 'line2' | 'city' | 'region' | 'postal_code' | 'country'>): string =>
  [a.line1, a.line2, [a.city, [a.region, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', '), a.country === 'US' ? '' : a.country].filter(Boolean).join(', ');

export interface NewPerson { first_name: string; last_name: string; birth_year: number | null; is_player: boolean; gender?: Gender | null; email?: string; phone?: string }
/**
 * Creates the person, then the email and the phone. The person is never undone when a contact fails:
 * `problems` says which one failed and why, so the screen can tell staff to add it on the person's page.
 */
export async function createPersonWithContacts(
  api: Pick<PeopleApi, 'createPerson' | 'addAddress' | 'addPhone'>, b: NewPerson,
): Promise<{ person: Person; problems: string[] }> {
  const { email, phone, ...rest } = b;
  const body: Record<string, unknown> = { ...rest };
  if (!rest.gender) delete body.gender;
  const person = (await api.createPerson(body)).data;
  const problems: string[] = [];
  const text = (e: unknown) => (e as { message?: string })?.message || 'unknown error';
  if (email?.trim()) { try { await api.addAddress(person.id, { address: email.trim() }); } catch (e) { problems.push(`The email was not saved: ${text(e)}`); } }
  if (phone?.trim()) { try { await api.addPhone(person.id, { phone: phone.trim() }); } catch (e) { problems.push(`The phone number was not saved: ${text(e)}`); } }
  return { person, problems };
}

export const STATUS_FILTERS = ['active', 'inactive', 'archived', 'deceased', 'all'] as const;
export const PLAYER_FILTERS = ['all', 'players', 'adults'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export type PlayerFilter = (typeof PLAYER_FILTERS)[number];
export const parseStatus = (v: string | null): StatusFilter => ((STATUS_FILTERS as readonly string[]).includes(v ?? '') ? (v as StatusFilter) : 'active');
export const parsePlayer = (v: string | null): PlayerFilter => ((PLAYER_FILTERS as readonly string[]).includes(v ?? '') ? (v as PlayerFilter) : 'all');
export const PAGE_SIZE = 50;

/** The API query for the list page filters. "All" statuses sends nothing (the API hides only merged people). */
export function peopleQuery(f: { q: string | null; status: StatusFilter; player: PlayerFilter; page: number; gender?: GenderFilter }): Record<string, string | number | undefined> {
  return {
    q: f.q?.trim() || undefined,
    status: f.status === 'all' ? undefined : f.status,
    is_player: f.player === 'players' ? 'true' : f.player === 'adults' ? 'false' : undefined,
    gender: f.gender && f.gender !== 'all' ? f.gender : undefined,
    limit: PAGE_SIZE,
    offset: Math.max(0, f.page) * PAGE_SIZE,
  };
}

export const RELATION_LABEL: Record<string, string> = { parent: 'Parent', step_parent: 'Step-parent', guardian: 'Guardian', grandparent: 'Grandparent', sibling: 'Sibling', other: 'Other' };
export const END_REASONS: [string, string][] = [['changed', 'Things changed'], ['no_longer_involved', 'No longer involved'], ['requested', 'They asked'], ['data_fix', 'Fixing a mistake'], ['deceased', 'Deceased'], ['other', 'Other']];
export const REMOVE_REASONS: [string, string][] = [['changed', 'They changed address'], ['not_theirs', 'Not their address'], ['requested', 'They asked'], ['bounced', 'It bounced'], ['data_fix', 'Fixing a mistake']];
export const ROLE_LABEL: Record<string, string> = { player: 'Player', coach: 'Coach', assistant_coach: 'Assistant coach', manager: 'Manager', other: 'Other' };
export const DELIVER_LABEL: Record<DeliverTo, string> = { contacts: 'The adults (parents and guardians)', subjects: 'The players themselves', both: 'Both' };

export const SKIP_LABEL: Record<string, string> = {
  ROSTER_ALREADY_OPEN: 'Already on the team', ROSTER_OVERLAP: 'Dates overlap a row on this team', NOT_A_PLAYER: 'Is no longer marked as a player', PERSON_NOT_USABLE: 'Merged or deceased',
};
export const skipText = (code: string) => SKIP_LABEL[code] ?? code;

export const COUNT_LABEL: Record<string, string> = {
  people_created: 'New people', people_filled: 'Blanks filled', people_matched: 'Already known', addresses_created: 'New addresses', phones_created: 'Phone numbers', postal_addresses_created: 'Postal addresses', address_links_created: 'Addresses linked',
  relationships_created: 'New relationships', recipient_links_created: 'Mail links', rows_total: 'Rows in file', rows_error: 'Rows with errors', rows_possible_duplicate: 'Possible duplicates',
  rows_blocked: 'Rows waiting on a duplicate', shared_address_links: 'Shared addresses', suppressed_addresses: 'Suppressed addresses', warnings: 'Warnings',
};
const COUNT_ORDER = ['rows_total', 'people_created', 'people_matched', 'people_filled', 'addresses_created', 'address_links_created', 'phones_created', 'postal_addresses_created', 'relationships_created', 'recipient_links_created', 'shared_address_links', 'rows_possible_duplicate', 'rows_blocked', 'rows_error', 'warnings'];
/** Counts in reading order with plain labels. Unknown keys are left out. */
export const countLines = (c: Record<string, number> | null | undefined): [string, number][] =>
  COUNT_ORDER.filter((k) => c && typeof c[k] === 'number').map((k) => [COUNT_LABEL[k] ?? k, (c as Record<string, number>)[k]]);

/** Short reading of the apply progress: "3 of 8 people". */
export function applyProgress(step: Pick<ApplyStep, 'applied_counts' | 'planned_counts'>): number | null {
  const plan = step.planned_counts ? Object.entries(step.planned_counts).filter(([k]) => k.endsWith('_created') || k === 'people_filled').reduce((a, [, v]) => a + v, 0) : 0;
  if (!plan) return null;
  const done = Object.entries(step.applied_counts ?? {}).filter(([k]) => k.endsWith('_created') || k === 'people_filled').reduce((a, [, v]) => a + v, 0);
  return Math.min(1, done / plan);
}

/** A segment rule from the form. Empty fields are left out so the API sees only what was chosen. */
export function ruleFrom(f: { team_id?: string; season_id?: string; age_group?: string; role?: string; group_id?: string }): Rule {
  const out: Rule = {};
  for (const k of ['team_id', 'season_id', 'age_group', 'role', 'group_id'] as const) if (f[k]?.trim()) out[k] = f[k]!.trim();
  return out;
}
export function ruleText(r: Rule, names: { team?: string; season?: string; group?: string } = {}): string {
  const parts: string[] = [];
  if (r.team_id) parts.push(`Team ${names.team ?? r.team_id}`);
  if (r.season_id) parts.push(`Season ${names.season ?? r.season_id}`);
  if (r.age_group) parts.push(`Age group ${r.age_group}`);
  if (r.role) parts.push(`Role ${ROLE_LABEL[r.role] ?? r.role}`);
  if (r.group_id) parts.push(`Group ${names.group ?? r.group_id}`);
  if (r.is_player !== undefined) parts.push(r.is_player ? 'Players only' : 'Adults only');
  return parts.join(', ') || 'Everyone active';
}

/** Menu hrefs of the People area, for links and tests. */
export const PEOPLE_HREF = '/people/';
export const MAIL_HREF = '/mail/';
export const personHref = (id: string, tab?: Tab) => `/people/view/${qs({ id, tab: tab && tab !== 'details' ? tab : undefined })}`;
export const teamHref = (id: string) => `/people/teams/view/${qs({ id })}`;
