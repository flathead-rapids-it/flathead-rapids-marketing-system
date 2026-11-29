import { NO_FILTERS, PAGE_SIZE, formatSize, formatWhen, parseTags, senderLabel, toQuery } from '../lib/library';

describe('toQuery', () => {
  const q = (f: Partial<typeof NO_FILTERS>, page = 0) => Object.fromEntries(new URLSearchParams(toQuery({ ...NO_FILTERS, ...f }, page)));

  it('sends only paging when nothing is filtered', () => {
    expect(q({})).toEqual({ date_by: 'taken', limit: String(PAGE_SIZE), offset: '0' });
  });

  it('uses the API names for type, tags and dates', () => {
    expect(q({ mediaType: 'video', tags: 'Soccer, goal  goal', from: '2026-11-01', to: '2026-11-30' })).toEqual({
      media_type: 'video',
      date_by: 'taken',
      tags: 'soccer,goal',
      date_from: '2026-11-01',
      // "to" includes the whole last day
      date_to: '2026-12-01',
      limit: String(PAGE_SIZE),
      offset: '0',
    });
  });

  it('ignores a half-typed date', () => expect(q({ from: '2026-1' })).not.toHaveProperty('date_from'));

  it('pages by PAGE_SIZE', () => expect(q({}, 2).offset).toBe(String(2 * PAGE_SIZE)));
});

it('parses tags case-free, without duplicates', () => expect(parseTags(' Team,team  field ')).toEqual(['team', 'field']));

it.each([
  [0, '—'],
  [null, '—'],
  [512, '512 B'],
  [2048, '2.0 KB'],
  ['2509455', '2.4 MB'],
  [50 * 1024 * 1024, '50 MB'],
])('size %p -> %s', (bytes, label) => expect(formatSize(bytes)).toBe(label));

it('says who sent a file', () => {
  expect(senderLabel('oid-1')).toBe('Team member (signed in)');
  expect(senderLabel(null)).toBe('Anonymous (screened by AI)');
});

it('can filter by upload date instead', () => {
  expect(new URLSearchParams(toQuery({ ...NO_FILTERS, dateBy: 'added' })).get('date_by')).toBe('added');
});

it('shows Unknown when the file has no time', () => {
  expect(formatWhen(null)).toBe('Unknown');
  expect(formatWhen('nope')).toBe('Unknown');
  expect(formatWhen('2026-09-12T20:30:00Z')).toMatch(/2026/);
});
