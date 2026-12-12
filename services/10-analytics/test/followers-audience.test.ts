import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { dayOfEnd } from '../src/adapters/account-history.js';
import { createGraph } from '../src/adapters/graph.js';
import { facebook } from '../src/adapters/facebook.js';
import { MAPS } from '../src/adapters/index.js';
import { instagram } from '../src/adapters/instagram.js';
import { accountBackfill } from '../src/collector/account-backfill.js';
import { syncRegistry } from '../src/collector/sync.js';
import { mapObservations, validateRules } from '../src/core/mapping.js';
import { DIMS, METRICS } from '../src/core/registry.js';
import { audience, splitOf, type SplitRow } from '../src/rollup/audience.js';
import type { WindowRow } from '../src/rollup/reach.js';
import { followersGaugeNet, type DayRow } from '../src/rollup/index.js';

type Reply = { status?: number; body: unknown };
const NOW = new Date('2026-12-11T18:00:00Z');
let calls: { method?: string; path: string; q: Record<string, string> }[] = [];
const fetchFor = (route: (p: string, q: Record<string, string>) => Reply) => (async (url: string, init?: { method?: string }) => {
  const u = new URL(url);
  const p = u.pathname.replace(/^\/v23\.0/, '');
  const q = Object.fromEntries(u.searchParams);
  calls.push({ method: init?.method, path: p, q });
  const r = route(p, q);
  return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, headers: { get: () => null }, json: async () => r.body };
}) as unknown as typeof fetch;
const graph = (route: (p: string, q: Record<string, string>) => Reply) => createGraph({ fetch: fetchFor(route), systemToken: 'SYSTEM_TOKEN_FIXTURE', version: 'v23.0' });
const acct = (id: string) => ({ id: 'a1', platformObjectId: id, objectType: 'account', publishedAt: null, fetchStage: 0 });
const pageToken = { access_token: 'PAGE_TOKEN_FIXTURE' };

beforeEach(() => { process.env.META_PAGE_ID = '1000'; calls = []; });

describe('followers and the Instagram reach split (daily read)', () => {
  const split = (q: Record<string, string>) => ({
    data: [{ name: 'reach', total_value: { value: 300, breakdowns: [{ dimension_keys: ['follow_type'], results: [
      { dimension_values: ['FOLLOWER'], value: q.since ? 120 : 0 }, { dimension_values: ['NON_FOLLOWER'], value: 180 }] }] } }],
  });
  it('reads followers_count and the follow_type breakdown for 7 and 28 days; each part is its own row', async () => {
    const g = graph((p, q) => (p === '/1000' ? { body: pageToken } : p === '/555' ? { body: { followers_count: 1234 } } : { body: q.breakdown ? split(q) : { data: [{ total_value: { value: 300 } }] } }));
    const r = await instagram.fetchObject(acct('555'), g);
    expect(r.obs.find((o) => o.nativeName === 'account_followers')).toMatchObject({ dimKey: '', value: 1234, period: 'day', periodStart: new Date().toISOString().slice(0, 10) });
    const parts = r.obs.filter((o) => o.nativeName === 'account_reach_follow');
    expect(parts.map((o) => [o.dimKey, o.value])).toEqual([
      ['follow_type=follower;window=7', 120], ['follow_type=non_follower;window=7', 180], ['follow_type=follower;window=28', 120], ['follow_type=non_follower;window=28', 180],
    ]);
    expect(calls.every((c) => !c.method || c.method === 'GET')).toBe(true);
  });

  it('a refused breakdown is an unavailable row, and the plain reach still reads', async () => {
    const g = graph((p, q) => (p === '/1000' ? { body: pageToken } : p === '/555' ? { body: { followers_count: 10 } }
      : q.breakdown ? { status: 403, body: { error: { message: 'Permission denied', code: 10 } } } : { body: { data: [{ total_value: { value: 5 } }] } }));
    const r = await instagram.fetchObject(acct('555'), g);
    expect(r.obs.filter((o) => o.nativeName === 'account_reach').every((o) => o.value === 5)).toBe(true);
    expect(r.obs.filter((o) => o.nativeName === 'account_reach_follow').every((o) => o.availability === 'restricted' && o.value === null)).toBe(true);
  });

  it('Facebook reads followers_count and never a reach split', async () => {
    const g = graph((p) => (p === '/1000/insights' ? { body: { data: [] } } : { body: { ...pageToken, followers_count: 777 } }));
    const r = await facebook.fetchObject(acct('1000'), g);
    expect(r.obs.find((o) => o.nativeName === 'account_followers')).toMatchObject({ value: 777 });
    expect(r.obs.some((o) => o.nativeName === 'account_reach_follow')).toBe(false);
  });

  it('map files stay valid; the split keeps both dimensions; followers map to the followers metric', () => {
    for (const rules of Object.values(MAPS)) expect(validateRules(rules, METRICS, DIMS)).toEqual([]);
    const native = [
      { nativeName: 'account_reach_follow', dimKey: 'follow_type=non_follower;window=28', period: 'window', periodStart: '2026-12-10', value: 9, availability: 'ok' as const },
      { nativeName: 'account_followers', dimKey: '', period: 'day', periodStart: '2026-12-11', value: 50, availability: 'ok' as const },
    ];
    const out = mapObservations(native, MAPS.instagram, { objectType: 'account', day: '2026-12-11' }, METRICS).mapped;
    expect(out).toMatchObject([{ metric: 'reach', dimKey: 'follow_type=non_follower;window=28', value: 9 }, { metric: 'followers', dimKey: '', value: 50 }]);
    expect(splitOf('follow_type=non_follower;window=28')).toEqual({ window: 28, part: 'non_follower' });
    expect(splitOf('window=7')).toBeNull();
  });
});

describe('audience (who we reached)', () => {
  const win = (platform: string, day: string, window: number, value: number): WindowRow => ({ platform, day, window, value, availability: 'ok' });
  const part = (day: string, window: number, p: string, value: number | null, availability = 'ok'): SplitRow => ({ platform: 'instagram', day, window, part: p, value, availability });
  const windows = [win('instagram', '2026-12-10', 7, 400), win('facebook', '2026-12-09', 7, 90)];
  const fol = [{ platform: 'instagram', day: '2026-12-11', value: 2000, availability: 'ok' }, { platform: 'facebook', day: '2026-12-11', value: 600, availability: 'ok' }];
  const splits = [part('2026-12-10', 7, 'follower', 100), part('2026-12-10', 7, 'non_follower', 300)];

  it('reach rate is reach over followers per channel; Instagram splits followers and new people; Facebook says views only', () => {
    const a = audience(windows, splits, fol, '2026-12-05', '2026-12-11');
    const ig = a.find((x) => x.platform === 'instagram')!;
    const fb = a.find((x) => x.platform === 'facebook')!;
    expect(ig).toMatchObject({ window: 7, reach_rate: 20, followers: { value: 2000 }, split: { followers: 100, new_people: 300, share_followers: 25 } });
    expect(fb).toMatchObject({ reach_rate: 15, split: null, split_reason: 'facebook_views_only' });
  });
  it('no number is invented: no followers means no rate; a missing part means no split; a 90 day range has no window', () => {
    expect(audience(windows, splits, [], '2026-12-05', '2026-12-11').every((x) => x.reach_rate === null)).toBe(true);
    expect(audience(windows, [part('2026-12-10', 7, 'follower', 100), part('2026-12-10', 7, 'non_follower', null, 'restricted')], fol, '2026-12-05', '2026-12-11')[1]).toMatchObject({ split: null, split_reason: 'no_data' });
    expect(audience(windows, splits, fol, '2026-09-13', '2026-12-11')[1]).toMatchObject({ window: null, split_reason: 'no_window' });
  });
  it('net followers add the channels, and need two days of readings', () => {
    const row = (objectId: string, day: string, value: number): DayRow => ({ objectId, objectType: 'account', platform: objectId, metric: 'followers', day, value, availability: 'ok', currency: null, side: 'organic' } as DayRow);
    expect(followersGaugeNet([row('ig', '2026-12-04', 100), row('ig', '2026-12-10', 110), row('fb', '2026-12-04', 50), row('fb', '2026-12-10', 48)])).toMatchObject({ status: 'ok', value: 8 });
    expect(followersGaugeNet([row('ig', '2026-12-10', 110)])).toMatchObject({ status: 'na' });
  });
});

describe('account backfill (one-off, through the collector code)', () => {
  let db: PGlite;
  const count = async (t: string, where = 'TRUE') => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE ${where}`)).rows[0].n;
  const series = (vals: [number, string][]) => ({ data: [{ values: vals.map(([value, end_time]) => ({ value, end_time })) }] });
  const route = (p: string, q: Record<string, string>): Reply => {
    if (p === '/1000') return { body: { ...pageToken, followers_count: 650 } };
    if (p === '/555') return { body: { followers_count: 1234 } };
    if (p === '/555/insights') return { body: q.metric_type === 'time_series' ? series([[30, '2026-12-09T08:00:00+0000'], [40, '2026-12-10T08:00:00+0000']]) : { data: [{ total_value: { value: 200 } }] } };
    if (p === '/1000/insights') {
      if (q.metric === 'page_follows') return { body: series([[600, '2026-12-09T08:00:00+0000'], [605, '2026-12-10T08:00:00+0000']]) };
      return { body: series([[Number({ day: 1, week: 7, days_28: 28 }[q.period]), '2026-12-09T08:00:00+0000'], [9, '2026-12-10T08:00:00+0000'], [99, '2999-01-01T08:00:00+0000']]) };
    }
    return { body: { error: { message: 'unexpected', code: 2 } } };
  };
  const deps = () => ({ db, fetch: fetchFor(route), token: 'TOKEN_FIXTURE', version: 'v23.0', now: () => NOW });

  // The adapters read the real clock for "today"; pin only Date so these day-exact checks do not break when the UTC day changes.
  beforeAll(() => { jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'] }); });
  afterAll(() => { jest.useRealTimers(); });
  beforeAll(async () => {
    db = new PGlite();
    const dir = path.join(__dirname, '../src/db/migrations');
    for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
    await db.exec('CREATE TABLE published_posts (id UUID PRIMARY KEY, campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, channel_post_id TEXT, status TEXT NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), permalink TEXT);');
    process.env.META_PAGE_ID = '1000';
    process.env.META_IG_USER_ID = '555';
    await syncRegistry(db);
    await db.query(`UPDATE meas_platform SET enabled = TRUE WHERE platform IN ('facebook','instagram')`);
    for (const [plat, id] of [['instagram', '555'], ['facebook', '1000']]) {
      await db.query(
        `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, title, published_at, attrs, next_fetch_at)
         SELECT a.id, $1, $2, 'account', 'acct', $3, '{}', $3 FROM meas_account a WHERE a.platform = $1`, [plat, id, NOW]);
    }
  });
  afterAll(async () => { await db.close(); });

  it('day edges: a value belongs to the day before its end time minus 12 hours', () => {
    expect(dayOfEnd('2026-12-10T08:00:00+0000')).toBe('2026-12-09');
    expect(dayOfEnd('2026-12-10T00:00:00+0000')).toBe('2026-12-09');
    expect(dayOfEnd('nonsense')).toBeNull();
  });

  it('Instagram: stores daily reach and the older windows with GET only, and a second run adds nothing', async () => {
    const r: any = await accountBackfill(deps(), { platform: 'instagram', days: 28 });
    expect(r).toMatchObject({ status: 'done', calls: 13 }); // page token, 1 series, 4 weeks, 1 month, then today's read (3 windows, followers, 2 split)
    expect(calls.every((c) => !c.method || c.method === 'GET')).toBe(true);
    const days = (await db.query<{ day: string }>(`SELECT to_char(day,'YYYY-MM-DD') AS day FROM meas_obs_daily WHERE metric='reach' AND dim_key='window=1' ORDER BY day`)).rows.map((x) => x.day);
    expect(days).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']); // the last one is today's own read of yesterday
    expect(await count('meas_obs_daily', `metric='reach' AND dim_key='window=7'`)).toBe(5);
    expect(await count('meas_obs_daily', `metric='reach' AND dim_key='window=28'`)).toBe(2);
    const before = await count('meas_obs');
    await accountBackfill(deps(), { platform: 'instagram', days: 28 });
    expect(await count('meas_obs')).toBe(before);
  });

  it('Facebook: one call per window and one for follower history; a value from the future is skipped', async () => {
    const r: any = await accountBackfill(deps(), { platform: 'facebook', days: 28 });
    expect(r).toMatchObject({ status: 'done', calls: 9 }); // page token, 3 windows, page_follows, then today's read (3 windows, followers)
    expect(await count('meas_obs_daily', `metric='reach' AND dim_key='window=28' AND value=28`)).toBe(1);
    expect(await count('meas_obs_daily', `metric='followers' AND day='2026-12-11' AND value=650`)).toBe(1);
    expect(await count('meas_obs_daily', `metric='followers' AND value IN (600, 605)`)).toBe(2);
    expect(await count('meas_obs_daily', `day > '2026-12-11'`)).toBe(0);
  });

  it('refuses a bad request before any call', async () => {
    calls = [];
    await expect(accountBackfill(deps(), { platform: 'tiktok' })).rejects.toThrow(/facebook or instagram/);
    await expect(accountBackfill(deps(), { platform: 'instagram', days: 90 })).rejects.toThrow(/between 7 and 28/);
    expect(calls).toHaveLength(0);
  });
});
