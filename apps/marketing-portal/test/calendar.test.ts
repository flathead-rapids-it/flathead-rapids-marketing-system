import {
  addDays, addMonths, applyFilters, dayKey, dayStartIso, groupByDay, isDayKey, parseDay, parseView, postLink, rangeFor, shift, timeText, viewDays, weekStart,
  type CalRow,
} from '../lib/calendar';

const row = (o: Partial<CalRow>): CalRow => ({
  item_id: 'i1', channel: 'facebook', objective_id: 'o1', objective_name: 'Spring', kind: 'image', caption_start: 'Hi', item_state: 'approved',
  photo_variant_id: null, scheduled_at: '2027-01-12T18:00:00Z', state: 'scheduled', dry_run: true, ...o,
});

describe('Denver days across DST', () => {
  it('midnight is UTC-7 in winter and UTC-6 in summer', () => {
    expect(dayStartIso('2027-01-12')).toBe('2027-01-12T07:00:00.000Z');
    expect(dayStartIso('2027-07-01')).toBe('2027-07-01T06:00:00.000Z');
  });
  it('spring forward 2027-03-14: the day is 23 hours', () => {
    expect(dayStartIso('2027-03-14')).toBe('2027-03-14T07:00:00.000Z');
    expect(dayStartIso('2027-03-15')).toBe('2027-03-15T06:00:00.000Z');
  });
  it('fall back 2027-11-07: the day is 25 hours', () => {
    expect(dayStartIso('2027-11-07')).toBe('2027-11-07T06:00:00.000Z');
    expect(dayStartIso('2027-11-08')).toBe('2027-11-08T07:00:00.000Z');
  });
  it('a week over a DST change is 167 hours, not 168', () => {
    const r = rangeFor('week', '2027-03-16');
    expect(r.days[0]).toBe('2027-03-14');
    expect((Date.parse(r.to) - Date.parse(r.from)) / 3_600_000).toBe(167);
  });
  it('dayKey puts a late evening in the right Denver day', () => {
    expect(dayKey('2027-03-14T08:30:00Z')).toBe('2027-03-14'); // 01:30 MST
    expect(dayKey('2027-03-14T05:30:00Z')).toBe('2027-03-13'); // 22:30 MST the night before
    expect(dayKey('2027-11-07T06:30:00Z')).toBe('2027-11-07'); // 00:30 MDT
    expect(dayKey('2027-11-07T07:30:00Z')).toBe('2027-11-07'); // 00:30 MST, the repeated hour
    expect(dayKey('2027-01-13T06:59:00Z')).toBe('2027-01-12');
    expect(dayKey('nope')).toBeNull();
  });
  it('shows the time in Denver', () => {
    expect(timeText('2027-07-01T18:30:00Z')).toBe('12:30 PM');
    expect(timeText('2027-01-12T18:30:00Z')).toBe('11:30 AM');
  });
});

describe('ranges', () => {
  it('week starts on Sunday', () => {
    expect(weekStart('2027-01-12')).toBe('2027-01-10');
    expect(viewDays('week', '2027-01-12')).toHaveLength(7);
  });
  it('month is whole weeks and under the API cap of 62 days', () => {
    const d = viewDays('month', '2027-02-10');
    expect(d[0]).toBe('2027-01-31');
    expect(d[d.length - 1]).toBe('2027-03-06');
    expect(d.length % 7).toBe(0);
    for (const m of ['2027-01-01', '2027-05-01', '2027-08-01']) expect(viewDays('month', m).length).toBeLessThanOrEqual(42);
    const r = rangeFor('month', '2027-03-20');
    expect((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000).toBeLessThanOrEqual(62);
  });
  it('steps by week and by month without skipping a month on the 31st', () => {
    expect(shift('week', '2027-01-12', 1)).toBe('2027-01-19');
    expect(shift('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(addMonths('2027-12-15', 1)).toBe('2028-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('url state', () => {
  it('reads a good date and view, falls back otherwise', () => {
    expect(isDayKey('2027-02-30')).toBe(false);
    expect(parseDay('2027-01-12')).toBe('2027-01-12');
    expect(parseDay('junk', new Date('2027-01-12T20:00:00Z'))).toBe('2027-01-12');
    expect(parseView('month')).toBe('month');
    expect(parseView('x')).toBe('week');
  });
  it('links a chip to the post', () => {
    expect(postLink({ objective_id: 'o1', item_id: 'i1' })).toBe('/objectives/?id=o1&tab=posts&item=i1');
  });
});

describe('rows', () => {
  it('groups by Denver day in time order', () => {
    const g = groupByDay([
      row({ item_id: 'b', scheduled_at: '2027-01-13T06:30:00Z' }), // still Jan 12 in Denver
      row({ item_id: 'a', scheduled_at: '2027-01-12T15:00:00Z' }),
      row({ item_id: 'c', scheduled_at: '2027-01-13T08:00:00Z' }),
    ]);
    expect([...g.keys()]).toEqual(['2027-01-12', '2027-01-13']);
    expect(g.get('2027-01-12')!.map((r) => r.item_id)).toEqual(['a', 'b']);
  });
  it('filters by channel and mode', () => {
    const rows = [row({ item_id: 'a' }), row({ item_id: 'b', channel: 'instagram', dry_run: false })];
    expect(applyFilters(rows, { channel: 'instagram', mode: null }).map((r) => r.item_id)).toEqual(['b']);
    expect(applyFilters(rows, { channel: null, mode: 'live' }).map((r) => r.item_id)).toEqual(['b']);
    expect(applyFilters(rows, { channel: null, mode: 'practice' }).map((r) => r.item_id)).toEqual(['a']);
    expect(applyFilters(rows, { channel: null, mode: null })).toHaveLength(2);
  });
});
