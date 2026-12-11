import { addDays, eachDay, previousRange, weekStart } from '../src/rollup/dates';
import { bucketSeries, buildObjects, DEFS, delta, derivedScope, followersGaugeNet, metricScope, median, scopeFor, type DayRow } from '../src/rollup/index';

const row = (o: Partial<DayRow> & { metric: string; day: string }): DayRow => ({
  objectId: 'o1', objectType: 'post', platform: 'instagram', side: 'organic', value: 1, availability: 'ok', currency: null, ...o,
});
const na = (o: Partial<DayRow> & { metric: string; day: string }) => row({ ...o, value: null, availability: 'na' });
const scope = (metric: string, rows: DayRow[]) => metricScope(DEFS.get(metric)!, buildObjects(rows));

describe('rollup: additive metrics', () => {
  it('adds ok days of one object and ok objects together', () => {
    const rows = [
      row({ metric: 'views', day: '2026-12-01', value: 10 }),
      row({ metric: 'views', day: '2026-12-02', value: 5 }),
      row({ metric: 'views', day: '2026-12-01', objectId: 'o2', value: 100 }),
    ];
    expect(scope('views', rows)).toMatchObject({ value: 115, availability: 'ok', n_ok: 2, n_na: 0 });
  });

  it('counts na and never adds it as 0', () => {
    const rows = [row({ metric: 'views', day: '2026-12-01', value: 10 }), na({ metric: 'views', day: '2026-12-01', objectId: 'o2' })];
    const s = scope('views', rows);
    expect(s).toMatchObject({ value: 10, n_ok: 1, n_na: 1, reason: 'partial' });
  });

  it('gives null, not 0, when no object has an ok value', () => {
    const s = scope('views', [na({ metric: 'views', day: '2026-12-01' })]);
    expect(s).toMatchObject({ value: null, availability: 'na', n_ok: 0, n_na: 1, reason: 'not_available' });
  });

  it('reports pending as settling, not as na', () => {
    const s = scope('views', [row({ metric: 'views', day: '2026-12-01', value: null, availability: 'pending' })]);
    expect(s).toMatchObject({ value: null, availability: 'pending', n_pending: 1, reason: 'settling' });
  });

  it('is empty, not zero, for no rows', () => {
    expect(metricScope(DEFS.get('views')!, [])).toMatchObject({ value: null, availability: 'na', n_ok: 0, n_na: 0, reason: 'no_data' });
  });
});

describe('rollup: unique and non-additive metrics are never summed', () => {
  it('ignores per-post reach and takes the account value (latest day)', () => {
    const rows = [
      row({ metric: 'reach', day: '2026-12-01', value: 40, objectId: 'p1' }),
      row({ metric: 'reach', day: '2026-12-01', value: 60, objectId: 'p2' }),
      row({ metric: 'reach', day: '2026-12-01', value: 500, objectId: 'a1', objectType: 'account' }),
      row({ metric: 'reach', day: '2026-12-02', value: 520, objectId: 'a1', objectType: 'account' }),
    ];
    expect(scope('reach', rows)).toMatchObject({ value: 520, n_ok: 1, as_of: '2026-12-02' });
  });

  it('says why when only posts report reach and no account total exists', () => {
    const rows = [row({ metric: 'reach', day: '2026-12-01', value: 40, objectId: 'p1' }), row({ metric: 'reach', day: '2026-12-01', value: 60, objectId: 'p2' })];
    expect(scope('reach', rows)).toMatchObject({ value: null, availability: 'na', reason: 'no_account_total' });
  });

  it('gives null when two accounts are mixed', () => {
    const rows = [
      row({ metric: 'reach', day: '2026-12-01', value: 500, objectId: 'a1', objectType: 'account' }),
      row({ metric: 'reach', day: '2026-12-01', value: 300, objectId: 'a2', objectType: 'account', platform: 'facebook' }),
    ];
    expect(scope('reach', rows)).toMatchObject({ value: null, n_ok: 2, reason: 'not_additive' });
  });

  it('gives null for followers over two accounts and a value for one', () => {
    const f = (id: string, v: number) => row({ metric: 'followers', day: '2026-12-01', value: v, objectId: id, objectType: 'account' });
    expect(scope('followers', [f('a1', 10), f('a2', 20)]).value).toBeNull();
    expect(scope('followers', [f('a1', 10)]).value).toBe(10);
  });
});

describe('rollup: currency', () => {
  it('sums one currency and refuses to mix two', () => {
    const s = (cur: string, id: string, v: number) => row({ metric: 'spend', day: '2026-12-01', value: v, currency: cur, objectId: id, side: 'paid' });
    expect(scope('spend', [s('USD', 'a', 5), s('USD', 'b', 7)])).toMatchObject({ value: 12, currency: 'USD' });
    expect(scope('spend', [s('USD', 'a', 5), s('EUR', 'b', 7)])).toMatchObject({ value: null, reason: 'mixed_currency' });
  });
});

describe('rollup: derived metrics', () => {
  const obj = (id: string, parts: Record<string, number | null>) =>
    Object.entries(parts).map(([metric, v]) => row({ metric, day: '2026-12-01', objectId: id, value: v, availability: v === null ? 'na' : 'ok' }));

  it('divides sums, not averages of ratios', () => {
    const rows = [...obj('p1', { interactions_std: 10, reach: 100 }), ...obj('p2', { interactions_std: 90, reach: 100 })];
    // (10+90)/(100+100) = 50%. An average of 10% and 90% would also be 50 here, so use unequal sizes below.
    expect(derivedScope('engagement_rate', buildObjects(rows))).toMatchObject({ value: 50, basis: 'reach', n_ok: 2 });
    const unequal = [...obj('p1', { interactions_std: 10, reach: 100 }), ...obj('p2', { interactions_std: 10, reach: 900 })];
    expect(derivedScope('engagement_rate', buildObjects(unequal)).value).toBe(2);
  });

  it('keeps one basis: objects without reach are left out, not mixed in', () => {
    const rows = [...obj('p1', { interactions_std: 10, reach: 100 }), ...obj('p2', { interactions_std: 50, reach: null, views: 500 })];
    expect(derivedScope('engagement_rate', buildObjects(rows))).toMatchObject({ value: 10, basis: 'reach', n_ok: 1, n_na: 1, reason: 'partial' });
  });

  it('falls back to views when no object has reach', () => {
    const rows = obj('p1', { interactions_std: 50, views: 500 });
    expect(derivedScope('engagement_rate', buildObjects(rows))).toMatchObject({ value: 10, basis: 'views' });
  });

  it('builds interactions_std from its parts when it is not stored', () => {
    const rows = [...obj('p1', { likes: 3, comments: 2, reach: 50 })];
    expect(derivedScope('engagement_rate', buildObjects(rows)).value).toBe(10);
  });

  it('is na with a reason when an input is missing, and for no objects', () => {
    expect(derivedScope('engagement_rate', buildObjects(obj('p1', { views: 5 })))).toMatchObject({ value: null, availability: 'na' });
    expect(derivedScope('engagement_rate', [])).toMatchObject({ value: null, reason: 'no_data' });
  });
});

describe('rollup: series, delta, helpers', () => {
  it('keeps empty buckets as null and sums a week', () => {
    const rows = [row({ metric: 'views', day: '2026-12-01', value: 4 }), row({ metric: 'views', day: '2026-12-03', value: 6 })];
    const days = eachDay('2026-11-30', '2026-12-06');
    const daily = bucketSeries(rows, days, 'day', (o) => scopeFor('views', o));
    expect(daily.map((b) => b.scope.value)).toEqual([null, 4, null, 6, null, null, null]);
    const weekly = bucketSeries(rows, days, 'week', (o) => scopeFor('views', o));
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toMatchObject({ period: '2026-11-30', scope: { value: 10 } });
  });

  it('shows a delta only when both periods have ok data, and inverts cost', () => {
    const ok = (v: number) => ({ value: v, availability: 'ok' as const, n_ok: 1, n_na: 0, n_pending: 0 });
    const none = { value: null, availability: 'na' as const, n_ok: 0, n_na: 1, n_pending: 0 };
    expect(delta(ok(110), ok(100), 'up')).toMatchObject({ abs: 10, pct: 10, tone: 'good' });
    expect(delta(ok(110), ok(100), 'down')).toMatchObject({ tone: 'bad' });
    expect(delta(ok(5), ok(0), 'up')).toMatchObject({ pct: null });
    expect(delta(ok(5), none, 'up')).toBeNull();
    expect(delta(none, ok(5), 'up')).toBeNull();
    expect(delta(ok(5), null, 'up')).toBeNull();
  });

  it('nets followers from the gauge for one account only', () => {
    const f = (day: string, v: number, id = 'a1') => row({ metric: 'followers', day, value: v, objectId: id, objectType: 'account' });
    expect(followersGaugeNet([f('2026-12-01', 100), f('2026-12-05', 112)])).toMatchObject({ status: 'ok', value: 12 });
    expect(followersGaugeNet([f('2026-12-01', 100), f('2026-12-01', 5, 'a2')]).status).toBe('na');
    expect(followersGaugeNet([]).status).toBe('na');
  });

  it('date helpers', () => {
    expect(previousRange('2026-12-01', '2026-12-07')).toEqual({ from: '2026-11-24', to: '2026-11-30' });
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // Sunday belongs to the week of Monday 30 Nov
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
  });
});
