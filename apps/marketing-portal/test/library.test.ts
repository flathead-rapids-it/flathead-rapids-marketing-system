import { appendUnique, gridUrl, videoPreload, PURGE_WORD, canHidePhoto, canManageHidden, hideConfirmText, purgeAllowed, NO_FILTERS, PAGE_SIZE, formatSize, statsCells, formatWhen, parseTags, uploaderLabel, toQuery } from '../lib/library';

describe('toQuery', () => {
  const q = (f: Partial<typeof NO_FILTERS>, cursor?: string) => Object.fromEntries(new URLSearchParams(toQuery({ ...NO_FILTERS, ...f }, cursor)));

  it('sends only paging when nothing is filtered', () => {
    expect(q({})).toEqual({ date_by: 'taken', limit: String(PAGE_SIZE) });
  });

  it('uses the API names for type, tags and dates', () => {
    expect(q({ mediaType: 'video', tags: 'Soccer, goal,  Goal', from: '2026-11-01', to: '2026-11-30' })).toEqual({
      media_type: 'video',
      date_by: 'taken',
      tags: 'soccer,goal',
      date_from: '2026-11-01',
      // "to" includes the whole last day
      date_to: '2026-12-01',
      limit: String(PAGE_SIZE),
    });
  });

  it('ignores a half-typed date', () => expect(q({ from: '2026-1' })).not.toHaveProperty('date_from'));

  it('sends the cursor only when there is one, and never an offset', () => {
    expect(q({})).not.toHaveProperty('cursor');
    expect(q({}, 'abc').cursor).toBe('abc');
    expect(q({}, 'abc')).not.toHaveProperty('offset');
  });

  it('appendUnique skips photos already shown', () => {
    expect(appendUnique([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }])).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  });
});

it('parses tags case-free, without duplicates', () => expect(parseTags(' Team,team , Spring   2026 ')).toEqual(['team', 'spring 2026']));

it.each([
  [0, '—'],
  [null, '—'],
  [512, '512 B'],
  [2048, '2.0 KB'],
  ['2509455', '2.4 MB'],
  [50 * 1024 * 1024, '50 MB'],
])('size %p -> %s', (bytes, label) => expect(formatSize(bytes)).toBe(label));

it('says who sent a file, and never guesses for older files', () => {
  expect(uploaderLabel({ uploader_name: 'Pat Smith', uploader_contact: 'pat@example.com' })).toBe('Pat Smith (pat@example.com)');
  expect(uploaderLabel({ uploader_name: 'Pat Smith' })).toBe('Pat Smith');
  expect(uploaderLabel({ uploader_name: null, uploader_contact: null })).toBe('Unknown (before tracking)');
  expect(uploaderLabel({} as any)).toBe('Unknown (before tracking)');
});

it('sends the uploader filter only when it has text', () => {
  expect(new URLSearchParams(toQuery({ ...NO_FILTERS, uploader: ' pat ' })).get('uploader')).toBe('pat');
  expect(new URLSearchParams(toQuery(NO_FILTERS)).has('uploader')).toBe(false);
});

it('can filter by upload date instead', () => {
  expect(new URLSearchParams(toQuery({ ...NO_FILTERS, dateBy: 'added' })).get('date_by')).toBe('added');
});

it('shows Unknown when the file has no time', () => {
  expect(formatWhen(null)).toBe('Unknown');
  expect(formatWhen('nope')).toBe('Unknown');
  expect(formatWhen('2026-09-12T20:30:00Z')).toMatch(/2026/);
});

describe('delete rules', () => {
  const acct = (roles: string[]) => ({ idTokenClaims: { roles } });

  it('Delete (hide) is for managers and admins, not volunteers', () => {
    expect(canHidePhoto(acct(['marketing_manager']))).toBe(true);
    expect(canHidePhoto(acct(['admin']))).toBe(true);
    expect(canHidePhoto(acct(['volunteer']))).toBe(false);
    expect(canHidePhoto(null)).toBe(false);
  });

  it('Hidden list, Restore and Delete forever are for admins only', () => {
    expect(canManageHidden(acct(['admin']))).toBe(true);
    expect(canManageHidden(acct(['marketing_manager']))).toBe(false);
    expect(canManageHidden(acct(['volunteer']))).toBe(false);
  });

  it('Delete forever turns on only for the exact word', () => {
    expect(PURGE_WORD).toBe('DELETE');
    expect(purgeAllowed('DELETE')).toBe(true);
    expect(purgeAllowed(' DELETE ')).toBe(true);
    for (const t of ['', 'delete', 'Delete', 'DELET', 'DELETE it']) expect(purgeAllowed(t)).toBe(false);
  });

  it('the hide confirm names the photo and says it can come back', () => {
    expect(hideConfirmText('goal.jpg')).toContain('"goal.jpg"');
    expect(hideConfirmText('goal.jpg')).toContain('bring it back');
  });

  it('asks the API for hidden photos only when the admin filter is on', () => {
    expect(new URLSearchParams(toQuery({ ...NO_FILTERS, hidden: true })).get('status')).toBe('deleted');
    expect(new URLSearchParams(toQuery(NO_FILTERS)).has('status')).toBe(false);
  });
});

describe('statsCells', () => {
  const stats = { total: 12034, by_type: { photo: 11000, video: 1034 }, hidden: 7, with_post_images: 100, without_post_images: 11934, by_month: [] };
  it('shows the counts', () =>
    expect(statsCells(stats, false)).toEqual([
      { label: 'Total', value: '12,034' },
      { label: 'Photos', value: '11,000' },
      { label: 'Videos', value: '1,034' },
      { label: 'No post images', value: '11,934' },
    ]));
  it('adds Hidden for admins', () => expect(statsCells(stats, true).map((c) => c.label)).toContain('Hidden'));
  it('keeps every cell, as dashes, when the call failed', () => expect(statsCells(null, true).every((c) => c.value === '—')).toBe(true));
});

describe('gridUrl', () => {
  it('uses the thumbnail when there is one', () => expect(gridUrl({ thumb_url: 't', view_url: 'v' })).toBe('t'));
  it.each([[null], [undefined]])('falls back to the full file when thumb_url is %s', (thumb_url) => expect(gridUrl({ thumb_url, view_url: 'v' })).toBe('v'));
});

describe('videoPreload', () => {
  it('preloads metadata only for a playback copy; an original keeps preload none', () => {
    expect(videoPreload(true)).toBe('metadata');
    expect(videoPreload(false)).toBe('none');
    expect(videoPreload(undefined)).toBe('none');
  });
});
