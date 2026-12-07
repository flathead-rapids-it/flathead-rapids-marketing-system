import { NO_FILTERS, filterChips, filtersFromSearch, filtersToParams, withoutFilter } from '../lib/library';

const some = { ...NO_FILTERS, mediaType: 'photo' as const, tags: 'Goal, team', uploader: ' pat ', from: '2026-05-01', to: '2026-05-31', hidden: true, dateBy: 'added' as const };

describe('Library filters in the address bar', () => {
  it('writes nothing for defaults', () => {
    expect(Object.values(filtersToParams(NO_FILTERS)).every((v) => v === null)).toBe(true);
  });
  it('round-trips every filter', () => {
    const p = filtersToParams(some);
    const search = '?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();
    expect(filtersFromSearch(search)).toEqual({ ...some, tags: 'Goal, team', uploader: 'pat' });
  });
  it('ignores bad values and the asset param', () => {
    expect(filtersFromSearch('?type=bogus&from=nope&asset=abc&dates=x')).toEqual(NO_FILTERS);
  });
  it('drops hidden for people who are not admins', () => {
    expect(filtersFromSearch('?hidden=1', false).hidden).toBe(false);
    expect(filtersFromSearch('?hidden=1', true).hidden).toBe(true);
  });
  it('makes one chip per active filter and clears one at a time', () => {
    expect(filterChips(NO_FILTERS)).toEqual([]);
    expect(filterChips(some).map((c) => c.key)).toEqual(['mediaType', 'tags', 'uploader', 'from', 'to', 'hidden']);
    expect(filterChips(withoutFilter(some, 'tags')).map((c) => c.key)).not.toContain('tags');
    expect(withoutFilter(some, 'mediaType').mediaType).toBe('');
  });
});
