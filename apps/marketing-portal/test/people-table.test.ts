import { hiddenParam, parseHidden, parsePage, parseSort, tableParams } from '../lib/table-state';
import { DEFAULT_HIDDEN, DEFAULT_SORT, EMPTY_FILTERS, activeFilterCount, ageGroupOf, filterParams, parseFilters, rolesOf, tableQuery } from '../lib/people-table';
import { seasonCounts, uploadGotsport, yearOnlyCounts } from '../lib/gotsport-api';

const reader = (o: Record<string, string>) => (n: string) => o[n] ?? null;

describe('table state in the address bar', () => {
  it('reads sort, page and hidden columns, and ignores what it does not know', () => {
    expect(parseSort('email', 'desc', ['name', 'email'], DEFAULT_SORT)).toEqual({ id: 'email', desc: true });
    expect(parseSort('nope', 'desc', ['name'], DEFAULT_SORT)).toEqual(DEFAULT_SORT);
    expect(parsePage('3')).toBe(3);
    expect(parsePage('-2')).toBe(0);
    expect(parsePage(null)).toBe(0);
    expect(parseHidden(null, ['a', 'b'], ['b'])).toEqual(['b']);
    expect(parseHidden('none', ['a', 'b'], ['b'])).toEqual([]);
    expect(parseHidden('a,zzz', ['a', 'b'], [])).toEqual(['a']);
  });
  it('leaves defaults out of the address', () => {
    expect(hiddenParam(['b'], ['b'])).toBeNull();
    expect(hiddenParam([], ['b'])).toBe('none');
    const clean = tableParams('', { sort: DEFAULT_SORT, dflt: DEFAULT_SORT, page: 0, hidden: DEFAULT_HIDDEN, hiddenDefault: DEFAULT_HIDDEN });
    expect(Object.values(clean).every((v) => v === null)).toBe(true);
    const busy = tableParams('hist', { sort: { id: 'rows', desc: true }, dflt: DEFAULT_SORT, page: 2, hidden: [], hiddenDefault: ['x'] });
    expect(busy).toEqual({ histsort: 'rows', histdir: 'desc', histpage: '2', histhide: 'none' });
  });
});

describe('people filters', () => {
  it('start clean, and a clean page has a clean address', () => {
    const f = parseFilters(reader({}));
    expect(f).toEqual(EMPTY_FILTERS);
    expect(activeFilterCount(f)).toBe(0);
    expect(Object.values(filterParams(f)).every((v) => v === null)).toBe(true);
  });
  it('round-trips through the address, and counts what is on', () => {
    const f = parseFilters(reader({ q: 'smith', role: 'coach', has_email: 'no', dup: '1', season_id: 's1', age: '13', status: 'all', role2: 'x' }));
    expect(f).toMatchObject({ q: 'smith', role: 'coach', has_email: 'no', dup: true, season_id: 's1', age: '13', status: 'all' });
    expect(activeFilterCount(f)).toBe(7);
    expect(parseFilters((n) => filterParams(f)[n] ?? null)).toEqual(f);
  });
  it('drops unknown values, and still reads an old ?who=players link', () => {
    expect(parseFilters(reader({ role: 'king', status: 'x', has_email: 'maybe', age: 'abc', gender: 'other' }))).toEqual(EMPTY_FILTERS);
    expect(parseFilters(reader({ who: 'players' })).role).toBe('player');
  });
  it('builds the API query: page to offset, sort and direction', () => {
    const q = tableQuery(parseFilters(reader({ q: ' Doe ', opted_out: '1' })), { id: 'email', desc: true }, 2);
    expect(q).toMatchObject({ q: 'Doe', opted_out: '1', status: 'active', sort: 'email', dir: 'desc', limit: 50, offset: 100 });
    expect(q.role).toBeUndefined();
  });
  it('names the roles and the age group', () => {
    expect(rolesOf({ is_player: true, is_parent: true, is_coach: false, is_manager: false })).toEqual(['Player', 'Parent']);
    expect(ageGroupOf(2014, 2027)).toBe('U13');
    expect(ageGroupOf(null, 2027)).toBe('');
    expect(ageGroupOf(1980, 2027)).toBe('');
  });
});

describe('GotSport seasons', () => {
  it('lists the teams per season, newest first and Unknown last', () => {
    expect(seasonCounts({ people_new: 2, 'season:2026 Fall': 4, 'season:Unknown': 3, 'season:2027 Spring': 30, 'season:2026 Spring': 5, 'season:2025 Fall': 0, 'season_year_only:2027': 3 }))
      .toEqual([['2027 Spring', 30], ['2026 Spring', 5], ['2026 Fall', 4], ['Unknown', 3]]);
  });
  it('counts the Unknown teams whose year is known, newest year first', () => {
    expect(yearOnlyCounts({ 'season_year_only:2026': 2, 'season_year_only:2027': 5, 'season_year_only:2025': 0, 'season:Unknown': 7 })).toEqual([['2027', 5], ['2026', 2]]);
  });
  it('puts the assumed term in the address, but not with a chosen season', async () => {
    const doFetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ data: { id: 'r' } }) });
    await uploadGotsport('https://api.example.org', async () => 't', null, 'teams.csv', 'a', doFetch as any, 'spring');
    expect(doFetch.mock.calls[0][0]).toContain('term=spring&filename=teams.csv');
    await uploadGotsport('https://api.example.org', async () => 't', 's1', 'teams.csv', 'a', doFetch as any, 'spring');
    expect(doFetch.mock.calls[1][0]).not.toContain('term=');
  });
  it('uploads with no season in the address when none is chosen (each team gets its own)', async () => {
    const doFetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ data: { id: 'r' } }) });
    await uploadGotsport('https://api.example.org', async () => 't', null, 'teams.csv', 'a', doFetch as any);
    expect(doFetch.mock.calls[0][0]).toBe('https://api.example.org/mail/v1/gotsport/imports?filename=teams.csv');
    await uploadGotsport('https://api.example.org', async () => 't', 's1', 'teams.csv', 'a', doFetch as any);
    expect(doFetch.mock.calls[1][0]).toContain('season_id=s1&filename=teams.csv');
  });
});
