import { facebook } from '../src/adapters/facebook.js';
import { createGraph } from '../src/adapters/graph.js';
import { instagram } from '../src/adapters/instagram.js';
import { MAPS } from '../src/adapters/index.js';
import { mapObservations, validateRules } from '../src/core/mapping.js';
import { DIMS, METRICS } from '../src/core/registry.js';
import { accountReach, dailyReach, platformReach, reachPerPost, reachSeries, windowOf, type PostReach, type WindowRow } from '../src/rollup/reach.js';

type Reply = { status?: number; body: unknown };
function fakeGraph(route: (path: string, q: URLSearchParams) => Reply) {
  const calls: { path: string; query: URLSearchParams }[] = [];
  const f = (async (url: string) => {
    const u = new URL(url);
    calls.push({ path: u.pathname.replace(/^\/v23\.0/, ''), query: u.searchParams });
    const r = route(u.pathname.replace(/^\/v23\.0/, ''), u.searchParams);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, headers: { get: () => null }, json: async () => r.body };
  }) as unknown as typeof fetch;
  return { g: createGraph({ fetch: f, systemToken: 'SYSTEM_TOKEN_FIXTURE', version: 'v23.0' }), calls };
}
const acct = (objectType = 'account', id = '555') => ({ id: 'a1', platformObjectId: id, objectType, publishedAt: null, fetchStage: 0 });
const pageToken = { access_token: 'PAGE_TOKEN_FIXTURE' };

beforeEach(() => { process.env.META_PAGE_ID = '1000'; });

describe('instagram account reach', () => {
  it('asks once per window with since and until, and stores the number Meta computed, not a sum', async () => {
    const { g, calls } = fakeGraph((path, q) => {
      if (path === '/1000') return { body: pageToken };
      const span = Number(q.get('until')) - Number(q.get('since'));
      const value = span < 90_000 ? 40 : span < 7 * 86_400 ? 200 : 500; // 1 day, 7 days, 28 days
      return { body: { data: [{ name: 'reach', period: 'day', total_value: { value } }] } };
    });
    const r = await instagram.fetchObject(acct(), g);
    expect(r.obs.filter((o) => o.nativeName === 'account_reach').map((o) => [o.dimKey, o.value, o.period])).toEqual([['window=1', 40, 'window'], ['window=7', 200, 'window'], ['window=28', 500, 'window']]);
    const ask = calls.filter((c) => c.path === '/555/insights' && !c.query.has('breakdown'));
    expect(ask).toHaveLength(3);
    expect(ask[0].query.get('metric')).toBe('reach');
    expect(ask[0].query.get('metric_type')).toBe('total_value');
    expect(ask.every((c) => !c.query.has('breakdown'))).toBe(true);
    expect(r.obs[0].periodStart).toBe(r.obs[2].periodStart);
  });

  it('a permission error becomes a restricted row for that window; the other windows still read', async () => {
    const { g } = fakeGraph((path, q) => {
      if (path === '/1000') return { body: pageToken };
      if (q.get('since') && Number(q.get('until')) - Number(q.get('since')) > 86_400 * 20) return { status: 403, body: { error: { message: 'Permission denied', code: 10 } } };
      return { body: { data: [{ name: 'reach', total_value: { value: 9 } }] } };
    });
    const r = await instagram.fetchObject(acct(), g);
    expect(r.obs[2]).toMatchObject({ dimKey: 'window=28', value: null, availability: 'restricted', reason: 'error_10' });
    expect(r.obs[0]).toMatchObject({ value: 9, availability: 'ok' });
  });

  it('an empty answer is na, never 0; an expired sign-in still stops the run', async () => {
    const empty = fakeGraph((path) => (path === '/1000' ? { body: pageToken } : { body: { data: [] } }));
    expect((await instagram.fetchObject(acct(), empty.g)).obs.every((o) => o.availability === 'na' && o.value === null)).toBe(true);
    const auth = fakeGraph((path) => (path === '/1000' ? { body: pageToken } : { status: 401, body: { error: { message: 'Invalid OAuth access token', code: 190 } } }));
    await expect(instagram.fetchObject(acct(), auth.g)).rejects.toBeTruthy();
  });

  it('an account is read every 24 hours, forever', () => {
    expect(instagram.schedule({ objectType: 'account', ageHours: 5000, stage: 12 })).toEqual({ delayHours: 24, nextStage: 13 });
    expect(facebook.schedule({ objectType: 'account', ageHours: 0, stage: 0 })).toEqual({ delayHours: 24, nextStage: 1 });
  });
});

describe('facebook account reach', () => {
  const val = (v: number, end: string) => ({ data: [{ name: 'page_total_media_view_unique', values: [{ value: v - 1, end_time: '2026-12-08T08:00:00+0000' }, { value: v, end_time: end }] }] });
  it('reads day, week and days_28 and puts each number on the last day of its window', async () => {
    const { g, calls } = fakeGraph((path, q) => (path === '/1000' ? { body: pageToken } : { body: val({ day: 11, week: 70, days_28: 280 }[q.get('period')!]!, '2026-12-10T08:00:00+0000') }));
    const r = await facebook.fetchObject(acct('account', '1000'), g);
    expect(r.obs.filter((o) => o.nativeName === 'account_reach').map((o) => [o.dimKey, o.value, o.periodStart])).toEqual([['window=1', 11, '2026-12-09'], ['window=7', 70, '2026-12-09'], ['window=28', 280, '2026-12-09']]);
    expect(calls.filter((c) => c.path === '/1000/insights').map((c) => c.query.get('metric'))).toEqual(Array(3).fill('page_total_media_view_unique'));
  });

  it('a value stamped in the future is a partial day and is skipped', async () => {
    const { g } = fakeGraph((path) => (path === '/1000' ? { body: pageToken } : { body: { data: [{ values: [{ value: 5, end_time: '2026-12-08T08:00:00+0000' }, { value: 99, end_time: '2999-01-01T08:00:00+0000' }] }] } }));
    expect((await facebook.fetchObject(acct('account', '1000'), g)).obs[0]).toMatchObject({ value: 5, periodStart: '2026-12-07' });
  });
});

describe('map rules', () => {
  it('both map files stay valid and turn a window row into canonical reach with a window dimension', () => {
    for (const rules of Object.values(MAPS)) expect(validateRules(rules, METRICS, DIMS)).toEqual([]);
    const native = [{ nativeName: 'account_reach', dimKey: 'window=7', period: 'window', periodStart: '2026-12-09', value: 200, availability: 'ok' as const }];
    for (const p of ['instagram', 'facebook']) {
      const out = mapObservations(native, MAPS[p], { objectType: 'account', day: '2026-12-10' }, METRICS);
      expect(out.mapped).toMatchObject([{ metric: 'reach', dimKey: 'window=7', period: 'window', value: 200, quality: 'close' }]);
    }
  });

  it('a post is not read as an account window', () => {
    const native = [{ nativeName: 'account_reach', dimKey: 'window=7', period: 'window', periodStart: '2026-12-09', value: 200, availability: 'ok' as const }];
    expect(mapObservations(native, MAPS.instagram, { objectType: 'image', day: '2026-12-10' }, METRICS).mapped).toEqual([]);
  });
});

const w = (platform: string, day: string, window: number, value: number | null, availability = 'ok'): WindowRow => ({ platform, day, window, value, availability });

describe('account reach for a range', () => {
  const rows = [w('instagram', '2026-12-09', 7, 200), w('instagram', '2026-12-09', 28, 500), w('facebook', '2026-12-09', 7, 90), w('instagram', '2026-12-09', 1, 30)];
  it('a 7 day range uses the 7 day number, per platform, and has no total across platforms', () => {
    const r = accountReach(rows, '2026-12-04', '2026-12-10');
    expect(r.by_platform.instagram).toMatchObject({ value: 200, as_of: '2026-12-09', basis: 'window_7d' });
    expect(r.by_platform.facebook.value).toBe(90);
    expect(r.current).toMatchObject({ value: null, reason: 'by_platform', n_ok: 2 });
  });
  it('one platform chosen: its own number', () => {
    expect(accountReach(rows, '2026-12-04', '2026-12-10', 'instagram').current.value).toBe(200);
  });
  it('a range with no stored window (for example 90 days) says so and never adds days', () => {
    expect(platformReach(rows, 'instagram', '2026-09-12', '2026-12-10')).toMatchObject({ value: null, reason: 'no_window' });
    expect(accountReach(rows, '2026-09-12', '2026-12-10').current).toMatchObject({ value: null, reason: 'no_window' });
  });
  it('a number that ended more than 3 days before the range end is not used', () => {
    expect(platformReach(rows, 'instagram', '2026-12-08', '2026-12-14')).toMatchObject({ value: null, reason: 'no_data' });
  });
  it('the newest ok read wins, and a permission gap is named', () => {
    expect(platformReach([w('instagram', '2026-12-08', 7, 150), w('instagram', '2026-12-09', 7, 200)], 'instagram', '2026-12-04', '2026-12-10').value).toBe(200);
    expect(platformReach([w('instagram', '2026-12-09', 7, null, 'restricted')], 'instagram', '2026-12-04', '2026-12-10')).toMatchObject({ value: null, reason: 'no_permission' });
  });
  it('the sparkline and trend use each platform on its own', () => {
    expect(dailyReach(rows, 'instagram', ['2026-12-08', '2026-12-09']).map((p) => p.value)).toEqual([null, 30]);
    expect(dailyReach(rows, undefined, ['2026-12-09']).map((p) => p.value)).toEqual([null]);
    expect(reachSeries(rows, 'instagram', ['2026-12-09', '2026-12-10'], 'day').map((p) => p.value)).toEqual([30, null]);
    expect(reachSeries(rows, 'instagram', ['2026-12-07'], 'week')[0]).toMatchObject({ value: 200 }); // week of Mon 2026-12-07
  });
  it('windowOf reads only window=N', () => {
    expect([windowOf('window=7'), windowOf(''), windowOf('type=love')]).toEqual([7, 0, 0]);
  });
});

describe('reach per post', () => {
  const p = (id: string, platform: string, type: string, value: number, settling = false): PostReach => ({ id, title: id, platform, type, value, published_at: null, settling });
  it('gives the typical post, the best post and each type, and no total', () => {
    const r = reachPerPost([p('a', 'instagram', 'short_video', 100), p('b', 'instagram', 'image', 20), p('c', 'facebook', 'image', 40), p('d', 'facebook', 'short_video', 10, true)], 2);
    expect(r).toMatchObject({ n_posts: 4, without: 2, n_settling: 1, median: 30, average: 43, best: { id: 'a', value: 100 } });
    expect(r.by_type.map((g) => [g.key, g.n, g.median])).toEqual([['short_video', 2, 55], ['image', 2, 30]]);
    expect(r).not.toHaveProperty('total');
  });
  it('no posts: nulls, not zeros', () => {
    expect(reachPerPost([], 3)).toMatchObject({ n_posts: 0, without: 3, median: null, average: null, best: null, by_type: [] });
  });
});
