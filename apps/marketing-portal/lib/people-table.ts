// The People table: what the address bar holds, the query for GET /mail/v1/people/table, and the plain words. Pure, so it tests in node.
import type { SortState } from './table-state';

export interface PeopleRow {
  id: string; first_name: string; last_name: string; birth_year: number | null; birth_date: string | null; gender: string | null; is_player: boolean; status: string;
  created_at: string; source: string; is_parent: boolean; is_coach: boolean; is_manager: boolean; opted_out: boolean; possible_duplicate: boolean; recently_imported: boolean;
  email: string | null; phone: string | null; teams: string | null; gotsport_ids: string | null;
}
export interface PeopleCounts { all: number; player: number; parent: number; coach: number; manager: number; has_email: number; no_email: number; opted_out: number; dup: number; recent: number }
export interface PeopleTableAnswer {
  data: PeopleRow[]; total: number; limit: number; offset: number; counts: PeopleCounts;
  facets: { ages: { age: number; n: number }[]; seasons: { id: string; name: string; n: number }[]; recent_days: number; season_end_year: number };
}

export const TABLE_PAGE = 50;
export const SORT_COLUMNS = ['name', 'birth', 'status', 'created', 'email'] as const;
export const DEFAULT_SORT: SortState = { id: 'name', desc: false };
/** Every column of the table. The first one stays pinned. */
export const COLUMNS = ['name', 'roles', 'birth', 'teams', 'email', 'phone', 'gotsport', 'status', 'created', 'id'] as const;
export const DEFAULT_HIDDEN: string[] = ['phone', 'gotsport', 'created'];

export const ROLE_CHIPS = [['player', 'Players'], ['parent', 'Parents'], ['coach', 'Coaches'], ['manager', 'Managers']] as const;
export type RoleChip = (typeof ROLE_CHIPS)[number][0];
export const STATUSES = ['active', 'inactive', 'archived', 'deceased', 'all'] as const;
export const GENDERS = ['female', 'male', 'none'] as const;

/** The filters, as the address bar holds them. Every one is a plain string param. */
export interface PeopleFilters {
  q: string; status: string; role: string; has_email: string; opted_out: boolean; dup: boolean; recent: boolean; season_id: string; team_id: string; age: string; gender: string;
}
export const EMPTY_FILTERS: PeopleFilters = { q: '', status: 'active', role: '', has_email: '', opted_out: false, dup: false, recent: false, season_id: '', team_id: '', age: '', gender: '' };

const oneOf = (v: string | null | undefined, list: readonly string[], dflt = ''): string => (v && list.includes(v) ? v : dflt);

/** Reads the filters from `read(name)` (the address bar). Old links with ?who=players or ?who=adults still work. */
export function parseFilters(read: (name: string) => string | null): PeopleFilters {
  const who = read('who');
  return {
    q: (read('q') ?? '').slice(0, 100),
    status: oneOf(read('status'), STATUSES, 'active'),
    role: oneOf(read('role'), ROLE_CHIPS.map((r) => r[0]), who === 'players' ? 'player' : ''),
    has_email: oneOf(read('has_email'), ['yes', 'no']),
    opted_out: read('opted_out') === '1', dup: read('dup') === '1', recent: read('recent') === '1',
    season_id: read('season_id') ?? '', team_id: read('team_id') ?? '',
    age: /^\d{1,2}$/.test(read('age') ?? '') ? read('age')! : '',
    gender: oneOf(read('gender'), GENDERS),
  };
}

/** The address-bar params for the filters. A default is left out, so a clean page has a clean address. */
export function filterParams(f: PeopleFilters): Record<string, string | null> {
  return {
    q: f.q.trim() || null, status: f.status === 'active' ? null : f.status, role: f.role || null, has_email: f.has_email || null,
    opted_out: f.opted_out ? '1' : null, dup: f.dup ? '1' : null, recent: f.recent ? '1' : null,
    season_id: f.season_id || null, team_id: f.team_id || null, age: f.age || null, gender: f.gender || null, who: null,
  };
}

/** How many filters are on (the search counts; the status "active" does not). */
export const activeFilterCount = (f: PeopleFilters): number => Object.entries(filterParams(f)).filter(([k, v]) => v !== null && k !== 'who').length;

export function tableQuery(f: PeopleFilters, sort: SortState, page: number): Record<string, string | number | undefined> {
  const p = filterParams(f);
  return {
    q: p.q ?? undefined, status: f.status, role: p.role ?? undefined, has_email: p.has_email ?? undefined, opted_out: p.opted_out ?? undefined, dup: p.dup ?? undefined, recent: p.recent ?? undefined,
    season_id: p.season_id ?? undefined, team_id: p.team_id ?? undefined, age: p.age ?? undefined, gender: p.gender ?? undefined,
    sort: sort.id, dir: sort.desc ? 'desc' : 'asc', limit: TABLE_PAGE, offset: Math.max(0, page) * TABLE_PAGE,
  };
}

/** The roles a person has, in plain words. */
export function rolesOf(p: Pick<PeopleRow, 'is_player' | 'is_parent' | 'is_coach' | 'is_manager'>): string[] {
  return [p.is_player && 'Player', p.is_parent && 'Parent', p.is_coach && 'Coach', p.is_manager && 'Manager'].filter(Boolean) as string[];
}

/** U13 for a birth year, in the season that ends in `endYear`. Blank when the birth year is not known. */
export const ageGroupOf = (birthYear: number | null, endYear: number): string => (birthYear && endYear - birthYear >= 4 && endYear - birthYear <= 23 ? `U${endYear - birthYear}` : '');

export const chipLabel = (text: string, n: number | undefined) => `${text}${n === undefined ? '' : ` (${n})`}`;
