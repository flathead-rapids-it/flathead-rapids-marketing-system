import { RANGES, isRangeKey, rangeDates, totalsApi } from '../lib/mail-api-totals';

const fake = () => {
  const calls: { method: string; path: string }[] = [];
  const request = (async (method: string, path: string) => { calls.push({ method, path }); return { data: [] }; }) as any;
  return { calls, api: totalsApi({ request }) };
};

describe('rangeDates', () => {
  const now = new Date('2026-12-15T23:30:00Z');
  it('ends today and counts today, in UTC like the service', () => {
    expect(rangeDates('7d', now)).toEqual({ from: '2026-12-09', to: '2026-12-15' });
    expect(rangeDates('30d', now)).toEqual({ from: '2026-11-16', to: '2026-12-15' });
  });
  it('every range fits the 366 day limit of the service', () => {
    for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const { from, to } = rangeDates(k, now);
      expect((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1).toBeLessThanOrEqual(366);
    }
  });
  it('isRangeKey only accepts the known keys', () => {
    expect(isRangeKey('30d')).toBe(true);
    expect(isRangeKey('toString')).toBe(false);
    expect(isRangeKey(undefined)).toBe(false);
  });
});

describe('totalsApi', () => {
  it('calls the totals route, with the days when given and without them otherwise', async () => {
    const { api, calls } = fake();
    await api.totals();
    await api.totals({ from: '2026-12-01', to: '2026-12-15' });
    expect(calls).toEqual([
      { method: 'GET', path: '/mail/v1/reports/totals' },
      { method: 'GET', path: '/mail/v1/reports/totals?from=2026-12-01&to=2026-12-15' },
    ]);
  });
  it('lists sends of a range through the same route as the Reports list', async () => {
    const { api, calls } = fake();
    await api.reportSendsInRange({ from: '2026-12-01', to: '2026-12-31' });
    expect(calls[0].path).toBe('/mail/v1/reports/sends?from=2026-12-01&to=2026-12-31&limit=50');
  });
});
