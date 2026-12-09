import { readFileSync } from 'fs';
import { join } from 'path';
import { createApi } from '../lib/api';
import { NO_FILTERS, effectiveSort, filterChips, filtersFromSearch, filtersToParams, toSearchQuery, withoutFilter, parseTags } from '../lib/library';
import { isTyping, runShortcut, shortcutFor } from '../lib/shortcuts';

const C = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const sq = (f: Partial<typeof NO_FILTERS>, cursor?: string) => Object.fromEntries(new URLSearchParams(toSearchQuery({ ...NO_FILTERS, ...f }, cursor)));
const paramsOf = (f: typeof NO_FILTERS) => '?' + new URLSearchParams(Object.entries(filtersToParams(f)).filter(([, v]) => v) as [string, string][]).toString();

describe('toSearchQuery', () => {
  it('sends the date sort and paging by default', () => {
    expect(sq({})).toEqual({ date_by: 'taken', sort: 'taken', dir: 'desc', limit: '48' });
    expect(sq({ dateBy: 'added' }).sort).toBe('added');
  });
  it('an explicit sort wins over the dates choice', () => {
    expect(effectiveSort({ ...NO_FILTERS, sort: 'name', dateBy: 'added' })).toBe('name');
    expect(sq({ sort: 'rating', dir: 'asc' })).toMatchObject({ sort: 'rating', dir: 'asc' });
  });
  it('maps every new filter to the API name', () => {
    expect(sq({ q: ' goal ', tags: 'Soccer, Spring 2026', tagMode: 'any', notTags: 'person', ratingMin: 3, flag: 'pick', collection: C, mediaType: 'photo' })).toMatchObject({
      q: 'goal',
      tags: 'soccer,spring 2026',
      tag_mode: 'any',
      not_tags: 'person',
      rating_min: '3',
      flag: 'pick',
      collection: C,
      media_type: 'photo',
    });
  });
  it('leaves tag_mode out with no tags, and no_tags out when tags are set', () => {
    expect('tag_mode' in sq({ tagMode: 'any' })).toBe(false);
    expect(sq({ noTags: true }).no_tags).toBe('1');
    expect('no_tags' in sq({ noTags: true, tags: 'goal' })).toBe(false);
  });
  it('drops a collection that is not an id, and passes the cursor', () => {
    expect('collection' in sq({ collection: 'nope' })).toBe(false);
    expect(sq({}, 'abc').cursor).toBe('abc');
  });
});

describe('tags are separated by commas only', () => {
  it('keeps a multi-word tag whole', () => expect(parseTags('Spring 2026, goal')).toEqual(['spring 2026', 'goal']));
});

describe('new filters in the address bar', () => {
  const some = { ...NO_FILTERS, q: 'goal', sort: 'rating' as const, dir: 'asc' as const, tagMode: 'any' as const, notTags: 'person', noTags: true, ratingMin: 4, flag: 'reject' as const, collection: C };
  it('writes nothing for defaults and round-trips the rest', () => {
    expect(Object.values(filtersToParams(NO_FILTERS)).every((v) => v === null)).toBe(true);
    expect(filtersFromSearch(paramsOf(some))).toEqual(some);
  });
  it('ignores bad values', () => {
    expect(filtersFromSearch('?sort=bogus&dir=up&rating=9&flag=x&collection=nope&tagmode=z')).toEqual(NO_FILTERS);
  });
  it('makes a chip for each and clears one at a time', () => {
    expect(filterChips(some).map((c) => c.key)).toEqual(['q', 'notTags', 'noTags', 'ratingMin', 'flag', 'collection']);
    expect(withoutFilter(some, 'ratingMin').ratingMin).toBe(0);
    expect(filterChips({ ...NO_FILTERS, sort: 'name' })).toEqual([]);
  });
});

describe('keyboard shortcuts', () => {
  it('maps the keys', () => {
    expect(shortcutFor({ key: '/' })).toEqual({ type: 'search' });
    expect(shortcutFor({ key: '4' })).toEqual({ type: 'rate', value: 4 });
    expect(shortcutFor({ key: '0' })).toEqual({ type: 'rate', value: 0 });
    expect(shortcutFor({ key: 'P' })).toEqual({ type: 'flag', value: 'pick' });
    expect(shortcutFor({ key: 'x' })).toEqual({ type: 'flag', value: 'reject' });
    expect(shortcutFor({ key: 'u' })).toEqual({ type: 'flag', value: null });
    expect(shortcutFor({ key: 'ArrowRight' })).toEqual({ type: 'next' });
    expect(shortcutFor({ key: '6' })).toBeNull();
  });
  it('stays quiet while typing and with a modifier', () => {
    expect(shortcutFor({ key: 'p', target: { tagName: 'INPUT' } })).toBeNull();
    expect(shortcutFor({ key: 'p', target: { tagName: 'textarea' } })).toBeNull();
    expect(shortcutFor({ key: 'p', target: { isContentEditable: true } })).toBeNull();
    expect(isTyping({ tagName: 'BUTTON' })).toBe(false);
    expect(shortcutFor({ key: 'p', metaKey: true })).toBeNull();
    expect(shortcutFor({ key: 'r', ctrlKey: true })).toBeNull();
  });
  it('runs only a registered handler', () => {
    const rate = jest.fn();
    expect(runShortcut({ key: '3' }, { rate })).toBe(true);
    expect(rate).toHaveBeenCalledWith({ type: 'rate', value: 3 });
    expect(runShortcut({ key: 'p' }, { rate })).toBe(false);
  });
});

// Every client call, once: method, path and body. U2 to U4 only use these.
describe('Library client calls (typed contract)', () => {
  const run = async (call: (api: ReturnType<typeof createApi>) => Promise<unknown>) => {
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
    await call(createApi('https://a', async () => 't', f));
    const [url, init] = f.mock.calls[0];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
  };
  it.each([
    ['librarySearch', (a: any) => a.librarySearch('q=x'), 'GET', 'https://a/catalog/v1/library/search?q=x', undefined],
    ['libraryFacets', (a: any) => a.libraryFacets(''), 'GET', 'https://a/catalog/v1/library/facets', undefined],
    ['tags', (a: any) => a.tags('go', 50), 'GET', 'https://a/catalog/v1/tags?q=go&limit=50', undefined],
    ['createTag', (a: any) => a.createTag('Goal'), 'POST', 'https://a/catalog/v1/tags', { name: 'Goal' }],
    ['patchAsset', (a: any) => a.patchAsset('i d', { rating: 4 }), 'PATCH', 'https://a/catalog/v1/assets/i%20d', { rating: 4 }],
    ['bulk', (a: any) => a.bulk({ action: 'set_flag', ids: [C], flag: null }), 'POST', 'https://a/catalog/v1/assets/bulk', { action: 'set_flag', ids: [C], flag: null }],
    ['collections', (a: any) => a.collections(), 'GET', 'https://a/catalog/v1/collections', undefined],
    ['collection', (a: any) => a.collection(C), 'GET', `https://a/catalog/v1/collections/${C}`, undefined],
    ['createCollection', (a: any) => a.createCollection('Spring'), 'POST', 'https://a/catalog/v1/collections', { name: 'Spring', description: '' }],
    ['patchCollection', (a: any) => a.patchCollection(C, { name: 'B' }), 'PATCH', `https://a/catalog/v1/collections/${C}`, { name: 'B' }],
    ['deleteCollection', (a: any) => a.deleteCollection(C), 'DELETE', `https://a/catalog/v1/collections/${C}`, undefined],
    ['addToCollection', (a: any) => a.addToCollection(C, ['x']), 'POST', `https://a/catalog/v1/collections/${C}/assets`, { asset_ids: ['x'] }],
    ['removeFromCollection', (a: any) => a.removeFromCollection(C, ['x']), 'POST', `https://a/catalog/v1/collections/${C}/assets/remove`, { asset_ids: ['x'] }],
    ['views', (a: any) => a.views(), 'GET', 'https://a/catalog/v1/views', undefined],
    ['createView', (a: any) => a.createView('Best', 'tags=goal', true), 'POST', 'https://a/catalog/v1/views', { name: 'Best', query: 'tags=goal', shared: true }],
    ['patchView', (a: any) => a.patchView(C, { shared: false }), 'PATCH', `https://a/catalog/v1/views/${C}`, { shared: false }],
    ['deleteView', (a: any) => a.deleteView(C), 'DELETE', `https://a/catalog/v1/views/${C}`, undefined],
  ])('%s', async (_n, call, method, url, body) => {
    expect(await run(call as any)).toEqual({ url, method, body });
  });
});

describe('the page is split, and slots are mounted', () => {
  const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8');
  it('Library.tsx is small and mounts every part', () => {
    const page = read('Library');
    expect(page.split('\n').length).toBeLessThan(400);
    for (const part of ['LibraryFilterForm', 'LibrarySearch', 'LibrarySort', 'LibraryGrid', 'LibraryDetail', '<LibraryViews', '<LibraryCollections', '<LibraryBulkSlot']) expect(page).toContain(part);
  });
  it('falls back to GET /assets when /library/search is a 404', () => {
    const page = read('Library');
    expect(page).toContain('e.status === 404');
    expect(page).toContain('api.assets(toQuery(');
  });
  it('the search box waits 300 ms', () => {
    expect(read('LibrarySearch')).toContain('SEARCH_DELAY_MS = 300');
  });
});
