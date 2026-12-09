import { NO_FILTERS, filterChips, filtersFromSearch, filtersToParams, toSearchQuery, uploaderRows, withoutFilter, type UploaderOption } from '../lib/library';

const all: UploaderOption[] = [
  { name: 'Pat Smith', contact: 'pat@example.com', count: 3 },
  { name: 'Patricia S', contact: 'pat@example.com', count: 2 }, // same email, other name
  { name: 'Sam Lee', contact: 'sam@a.com', count: 1 },
  { name: 'Sam Lee', contact: 'sam@b.com', count: 4 }, // same name, other email
  { name: '', contact: '', count: 9 }, // before tracking
];

describe('uploader picker rows', () => {
  it('lists everyone with no text, one row per pair, with counts', () => {
    const rows = uploaderRows(all, '').filter((r) => r.name !== null);
    expect(rows.map((r) => [r.primary, r.secondary, r.count])).toEqual([
      ['Pat Smith', 'pat@example.com', 3],
      ['Patricia S', 'pat@example.com', 2],
      ['Sam Lee', 'sam@a.com', 1],
      ['Sam Lee', 'sam@b.com', 4],
      ['Unknown (before tracking)', '', 9],
    ]);
  });

  it('keeps the same email with two names as separate rows, plus an all-from-this-email row', () => {
    const rows = uploaderRows(all, 'pat@');
    expect(rows.map((r) => r.primary)).toEqual(['Pat Smith', 'Patricia S', 'All uploads from pat@example.com']);
    expect(rows[2]).toMatchObject({ name: null, contact: 'pat@example.com', count: 5 });
  });

  it('keeps the same name with two emails as separate rows', () => {
    const rows = uploaderRows(all, 'sam lee');
    expect(rows.map((r) => [r.name, r.contact])).toEqual([['Sam Lee', 'sam@a.com'], ['Sam Lee', 'sam@b.com']]);
  });

  it('matches name or email, any case, anywhere in the text', () => {
    expect(uploaderRows(all, 'EXAMPLE').length).toBeGreaterThan(0);
    expect(uploaderRows(all, 'tricia').map((r) => r.name)).toEqual(['Patricia S', null]); // the second is "all from this email"
    expect(uploaderRows(all, 'zzz')).toEqual([]);
  });

  it('finds the before-tracking row by typing unknown', () => {
    expect(uploaderRows(all, 'unknown').map((r) => r.name)).toEqual(['']);
  });
});

describe('exact uploader filter', () => {
  const pair = { ...NO_FILTERS, uploaderName: 'Pat Smith', uploaderContact: 'pat@example.com' };

  it('sends the exact pair, and only the email for "all from this email"', () => {
    const q = new URLSearchParams(toSearchQuery(pair));
    expect(q.get('uploader_name')).toBe('Pat Smith');
    expect(q.get('uploader_contact')).toBe('pat@example.com');
    const e = new URLSearchParams(toSearchQuery({ ...pair, uploaderName: null }));
    expect(e.has('uploader_name')).toBe(false);
    expect(e.get('uploader_contact')).toBe('pat@example.com');
  });

  it('sends empty values for before tracking, and nothing by default', () => {
    const q = new URLSearchParams(toSearchQuery({ ...NO_FILTERS, uploaderName: '', uploaderContact: '' }));
    expect(q.get('uploader_name')).toBe('');
    expect(q.get('uploader_contact')).toBe('');
    expect(new URLSearchParams(toSearchQuery(NO_FILTERS)).has('uploader_name')).toBe(false);
  });

  it('round-trips through the address bar, including before tracking', () => {
    for (const f of [pair, { ...pair, uploaderName: null }, { ...NO_FILTERS, uploaderName: '', uploaderContact: '' }]) {
      const p = filtersToParams(f);
      const search = '?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();
      expect(filtersFromSearch(search)).toEqual(f);
    }
  });

  it('has one chip that clears both parts', () => {
    expect(filterChips(pair).map((c) => c.label)).toEqual(['By Pat Smith (pat@example.com)']);
    expect(withoutFilter(pair, 'uploaderName')).toEqual(NO_FILTERS);
  });
});
