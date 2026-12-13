import { readFileSync } from 'fs';
import { join } from 'path';
import { createApi } from '../lib/api';
import { NO_FILTERS, filterChips, filtersFromSearch, filtersToParams, toSearchQuery, withoutFilter } from '../lib/library';
import { activityText } from '../lib/tags';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8');
const ID = '4f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

describe('Duplicates filter', () => {
  it('is off by default: no param, no chip, hidden copies are simply left out', () => {
    expect(filtersToParams(NO_FILTERS).dupes).toBeNull();
    expect(toSearchQuery(NO_FILTERS)).not.toContain('duplicates');
    expect(filterChips(NO_FILTERS)).toEqual([]);
  });
  it('goes into the address bar and the API query, and comes back', () => {
    for (const v of ['has', 'hidden'] as const) {
      const f = { ...NO_FILTERS, duplicates: v };
      expect(filtersToParams(f).dupes).toBe(v);
      expect(filtersFromSearch(`?dupes=${v}`).duplicates).toBe(v);
      expect(new URLSearchParams(toSearchQuery(f)).get('duplicates')).toBe(v);
    }
  });
  it('ignores a wrong value, and is not sent with the admin deleted-photos view', () => {
    expect(filtersFromSearch('?dupes=all').duplicates).toBe('');
    expect(toSearchQuery({ ...NO_FILTERS, duplicates: 'has', hidden: true })).not.toContain('duplicates');
  });
  it('has a chip that clears', () => {
    const f = { ...NO_FILTERS, duplicates: 'hidden' as const };
    expect(filterChips(f)).toEqual([{ key: 'duplicates', label: 'Hidden duplicates' }]);
    expect(withoutFilter(f, 'duplicates').duplicates).toBe('');
  });
});

describe('Duplicates API calls', () => {
  it('reads, undoes and hides again through the catalog service, one photo at a time', async () => {
    const f = jest.fn().mockResolvedValue(ok({}));
    const api = createApi('https://a', async () => 't', f);
    await api.assetDuplicates(ID);
    await api.undoDuplicate(ID);
    await api.hideDuplicateAgain(ID);
    expect(f.mock.calls.map((c) => [c[1].method, c[0]])).toEqual([
      ['GET', `https://a/catalog/v1/assets/${ID}/duplicates`],
      ['POST', `https://a/catalog/v1/assets/${ID}/duplicates/undo`],
      ['POST', `https://a/catalog/v1/assets/${ID}/duplicates/hide-again`],
    ]);
  });
});

describe('history text', () => {
  it('says what happened in plain words', () => {
    expect(activityText({ action: 'duplicate_undone', diff: {} })).toContain('brought this copy back');
    expect(activityText({ action: 'duplicate_hidden_again', diff: {} })).toContain('hid this copy again');
  });
});

describe('screens', () => {
  it('the Undo buttons show a wait indicator while the call runs', () => {
    const src = read('DuplicatesCard');
    expect(src.match(/<BusyButton/g)?.length).toBeGreaterThanOrEqual(4);
    expect(src).toContain('busyLabel="Bringing it back…"');
    expect(src).toContain('Nothing is deleted');
  });
  it('the grid says how many hidden copies a photo has, and marks a hidden copy', () => {
    const src = read('LibraryGrid');
    expect(src).toContain('dup_copies');
    expect(src).toContain('Hidden copy');
  });
  it('the filter sheet offers the Duplicates choice and the panel shows the card', () => {
    expect(read('LibraryFilters')).toContain('Hidden copies (to bring one back)');
    expect(read('LibraryDetail')).toContain('<DuplicatesCard');
  });
});
