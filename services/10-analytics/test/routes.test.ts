import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

let roles: string[] = ['marketing_manager'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (!roles.length) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'No token' });
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { createApp } from '../src/app';

const ID = '11111111-1111-4111-8111-111111111111';
const CAMP = '22222222-2222-4222-8222-222222222222';

// A fake database. `tables` holds what each kind of query returns; anything else is empty.
let tables: Record<string, any[]> = {};
const calls: { sql: string; params?: unknown[] }[] = [];
const db = {
  query: async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    const hit = Object.entries(tables).find(([k]) => sql.includes(k));
    return { rows: hit ? hit[1] : [] };
  },
};
const app = createApp({ db });

const daily = (o: Record<string, unknown>) => ({
  object_id: ID, metric: 'views', day: '2026-12-01', value: '10', availability: 'ok', currency: null,
  platform: 'instagram', object_type: 'post', title: 'Kickoff', permalink: 'https://x/y', published_at: '2026-11-30T20:00:00Z',
  attrs: {}, status: 'active', settled_at: null, side: 'organic', ...o,
});

beforeEach(() => { roles = ['marketing_manager']; tables = {}; calls.length = 0; });

const RANGE = 'from=2026-12-01&to=2026-12-07';
const GETS = [
  `/overview?${RANGE}`, `/trend?metric=views&${RANGE}`, `/breakdown?by=platform&${RANGE}`, `/top?metric=views&${RANGE}`,
  `/campaigns/${CAMP}`, '/best-times', '/freshness', `/objects/${ID}`, `/objects/${ID}/series?metric=views`, `/objects/${ID}/curves`,
];

describe('read API: sign-in and role', () => {
  it.each(GETS)('GET %s answers 401 without a token and 403 without the role', async (path) => {
    roles = [];
    expect((await request(app).get(path)).status).toBe(401);
    roles = ['viewer'];
    expect((await request(app).get(path)).status).toBe(403);
  });

  it.each([[`/objects/${ID}/refresh`], ['/link']])('POST %s answers 401 without a token', async (path) => {
    roles = [];
    expect((await request(app).post(path).send({})).status).toBe(401);
  });

  it('an unknown path stays 404 for a signed-in manager', async () => {
    expect((await request(app).get('/nope')).status).toBe(404);
  });
});

describe('read API: empty data is a correct answer', () => {
  it('overview: no rows gives empty true and null values with a reason, never 0', async () => {
    tables = { 'COUNT(*)': [{ n: '0' }] };
    const res = await request(app).get(`/overview?${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.body.empty).toBe(true);
    expect(res.body.objects).toEqual({ total: 0, settling: 0 });
    expect(res.body.cards.map((c: any) => c.metric)).toEqual(['views', 'reach', 'engagement_rate', 'net_follows', 'link_clicks']);
    for (const c of res.body.cards) {
      expect(c.current.value).toBeNull();
      expect(c.current.reason).toBe('no_data');
      expect(c.delta).toBeNull();
      expect(c.sparkline).toHaveLength(7);
      expect(c.sparkline.every((p: any) => p.value === null)).toBe(true);
    }
    expect(res.headers['cache-control']).toBe('private, max-age=60');
  });

  it('overview with compare=none has no previous period', async () => {
    const res = await request(app).get(`/overview?${RANGE}&compare=none`);
    expect(res.body.previous).toBeNull();
    expect(res.body.cards[0].previous).toBeNull();
  });

  it('trend, breakdown, top, best-times, freshness and curves answer with empty lists', async () => {
    const trend = (await request(app).get(`/trend?metric=views&${RANGE}`)).body;
    expect(trend.empty).toBe(true);
    expect(trend.series).toHaveLength(1);
    expect(trend.series[0].points).toHaveLength(7);
    expect((await request(app).get(`/breakdown?by=campaign&${RANGE}`)).body).toMatchObject({ empty: true, rows: [] });
    expect((await request(app).get(`/top?metric=views&${RANGE}`)).body).toMatchObject({ empty: true, items: [], unavailable: 0 });
    expect((await request(app).get('/best-times')).body).toMatchObject({ posts: 0, enough: false, cells: [] });
    expect((await request(app).get('/freshness')).body).toMatchObject({ accounts: [], stale: false, last_tick_at: null });
  });

  it('a campaign with no numbers is a 200 with empty true; an unknown campaign is 404', async () => {
    expect((await request(app).get(`/campaigns/${CAMP}`)).status).toBe(404);
    tables = { 'FROM campaigns': [{ id: CAMP, name: 'Spring', flight_start: '2026-11-01', flight_end: '2026-11-30' }] };
    const res = await request(app).get(`/campaigns/${CAMP}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ empty: true, objects: [], platforms: [] });
    expect(res.body.range).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('an object with no observations is 200 and empty; an unknown object is 404', async () => {
    expect((await request(app).get(`/objects/${ID}`)).status).toBe(404);
    tables = { 'FROM meas_object o JOIN meas_platform': [{ id: ID, platform: 'instagram', side: 'organic', object_type: 'post', status: 'active', duration_s: null }] };
    const res = await request(app).get(`/objects/${ID}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ empty: true, metrics: [], links: [] });
    expect(res.body.derived.engagement_rate.value).toBeNull();
    const curves = await request(app).get(`/objects/${ID}/curves`);
    expect(curves.body.curves).toEqual([]);
    const series = await request(app).get(`/objects/${ID}/series?metric=views`);
    expect(series.body).toMatchObject({ empty: true, snapshots: [], daily: [], breakdown: [] });
  });
});

describe('read API: with data', () => {
  it('overview sums ok, counts na, and compares only with ok data on both sides', async () => {
    tables = {
      'FROM meas_obs_daily': [
        daily({ day: '2026-12-02', value: '30' }),
        daily({ day: '2026-12-03', value: '20', object_id: '33333333-3333-4333-8333-333333333333' }),
        daily({ day: '2026-12-03', value: null, availability: 'na', object_id: '44444444-4444-4444-8444-444444444444' }),
        daily({ day: '2026-11-26', value: '25' }),
      ],
      'COUNT(*)': [{ n: '2' }],
    };
    const res = await request(app).get(`/overview?${RANGE}`);
    const views = res.body.cards[0];
    expect(res.body.empty).toBe(false);
    expect(views.current).toMatchObject({ value: 50, n_ok: 2, n_na: 1, reason: 'partial' });
    expect(views.previous.value).toBe(25);
    expect(views.delta).toMatchObject({ abs: 25, pct: 100, tone: 'good' });
    expect(views.by_platform.instagram.value).toBe(50);
    const reach = res.body.cards[1];
    expect(reach.current.value).toBeNull(); // reach from posts is not the account's reach
    expect(res.body.unlinked_objects).toBe(2);
    expect(res.body.objects).toEqual({ total: 3, settling: 3 });
  });

  it('every SQL statement is parameterized: user input never appears in the text', async () => {
    await request(app).get(`/trend?metric=views&${RANGE}&platform=instagram&campaign_id=${CAMP}`);
    const sql = calls.map((c) => c.sql).join('\n');
    expect(sql).not.toContain('instagram');
    expect(sql).not.toContain(CAMP);
    expect(calls.some((c) => c.params?.includes('instagram') && c.params?.includes(CAMP))).toBe(true);
  });

  it('top ranks ok values, lists unavailable ones as a count, and leaves out accounts', async () => {
    const B = '33333333-3333-4333-8333-333333333333';
    const C = '44444444-4444-4444-8444-444444444444';
    tables = {
      'FROM meas_obs_daily': [
        daily({ value: '10' }),
        daily({ value: '90', object_id: B, title: 'Big' }),
        daily({ value: null, availability: 'na', object_id: C }),
        daily({ value: '999', object_id: '55555555-5555-4555-8555-555555555555', object_type: 'account' }),
      ],
    };
    const res = await request(app).get(`/top?metric=views&${RANGE}&limit=1`);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ object_id: B, title: 'Big', value: 90 });
    expect(res.body.unavailable).toBe(1);
    const low = await request(app).get(`/top?metric=views&${RANGE}&limit=1&order=asc`);
    expect(low.body.items[0]).toMatchObject({ value: 10 });
    expect((await request(app).get(`/top?metric=views&${RANGE}&order=sideways`)).status).toBe(400);
  });

  it('breakdown by campaign names campaigns and groups the rest as not linked', async () => {
    const B = '33333333-3333-4333-8333-333333333333';
    tables = {
      'FROM meas_link': [{ object_id: ID, target_id: CAMP }],
      'FROM campaigns': [{ id: CAMP, name: 'Spring' }],
      'FROM meas_obs_daily': [daily({ value: '10' }), daily({ value: '40', object_id: B })],
    };
    const res = await request(app).get(`/breakdown?by=campaign&${RANGE}&metrics=views`);
    expect(res.body.rows.map((r: any) => [r.label, r.metrics.views.value])).toEqual([['Other posts', 40], ['Spring', 10]]);
  });

  it('object page: latest value per metric, lifetime before day, na with its reason', async () => {
    tables = {
      'FROM meas_object o JOIN meas_platform': [{ id: ID, platform: 'instagram', side: 'organic', object_type: 'post', status: 'active', duration_s: '12.5', published_at: '2026-11-30T20:00:00Z' }],
      'FROM meas_obs WHERE': [
        { metric: 'views', dim_key: '', period: 'lifetime', period_start: '1970-01-01', slot: 1, fetched_at: '2026-12-01T00:00:00Z', value: '70', availability: 'ok', reason: null, currency: null, quality: 'exact', age_s: 3600 },
        { metric: 'views', dim_key: '', period: 'day', period_start: '2026-12-02', slot: 2, fetched_at: '2026-12-02T00:00:00Z', value: '5', availability: 'ok', reason: null, currency: null, quality: 'exact', age_s: 7200 },
        { metric: 'reach', dim_key: '', period: 'lifetime', period_start: '1970-01-01', slot: 1, fetched_at: '2026-12-01T00:00:00Z', value: null, availability: 'na', reason: 'empty_response', currency: null, quality: 'exact', age_s: 3600 },
        { metric: 'likes', dim_key: 'reaction_type=love', period: 'lifetime', period_start: '1970-01-01', slot: 1, fetched_at: '2026-12-01T00:00:00Z', value: '3', availability: 'ok', reason: null, currency: null, quality: 'exact', age_s: 3600 },
      ],
      'FROM meas_link': [{ link_type: 'organic_of', target_kind: 'campaign', target_id: CAMP, source: 'publisher' }],
      'FROM campaigns': [{ id: CAMP, name: 'Spring' }],
    };
    const res = await request(app).get(`/objects/${ID}`);
    const by = Object.fromEntries(res.body.metrics.map((m: any) => [m.metric, m]));
    expect(by.views).toMatchObject({ value: 70, availability: 'ok' });
    expect(by.reach).toMatchObject({ value: null, availability: 'na', reason: 'empty_response' });
    expect(by.likes).toBeUndefined(); // only a breakdown row exists
    expect(res.body.metrics_with_breakdown).toEqual(['likes']);
    expect(res.body.links[0]).toMatchObject({ name: 'Spring', source: 'publisher' });
    expect(res.body.object.settled).toBe(false);
  });
});

describe('read API: bad input', () => {
  it.each([
    ['/overview?from=2026-13-01'],
    ['/overview?from=2026-12-08&to=2026-12-01'],
    ['/overview?from=2024-01-01&to=2026-12-01'],
    ['/overview?compare=sideways'],
    ['/overview?platform=a%27b'],
    ['/overview?platform=a&platform=b'],
    ['/trend'],
    ['/trend?metric=nope'],
    ['/trend?metric=views&grain=year'],
    ['/trend?metric=views&campaign_id=x'],
    ['/breakdown'],
    ['/breakdown?by=platform&metrics=views,nope'],
    ['/top?metric=engagement_rate'],
    ['/top?metric=views&limit=0'],
    ['/campaigns/not-a-uuid'],
    ['/objects/not-a-uuid'],
    [`/objects/${ID}/series`],
    [`/objects/${ID}/series?metric=views&dim_key=a%3Db%3Bc`],
  ])('GET %s answers 400 or 404 and no stack', async (path) => {
    const res = await request(app).get(path);
    expect([400, 404]).toContain(res.status);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/\.ts:|node_modules/);
  });
});

describe('read API: manager actions', () => {
  it('refresh queues, then answers 429 when it was fetched lately, and 404 for an unknown object', async () => {
    tables = { 'UPDATE meas_object': [{ id: ID }] };
    const ok = await request(app).post(`/objects/${ID}/refresh`);
    expect(ok.status).toBe(202);
    tables = { 'SELECT 1 FROM meas_object': [{ '?column?': 1 }] };
    expect((await request(app).post(`/objects/${ID}/refresh`)).status).toBe(429);
    tables = {};
    expect((await request(app).post(`/objects/${ID}/refresh`)).status).toBe(404);
  });

  it('link needs two UUIDs, an existing object and an existing campaign, and writes source manual', async () => {
    expect((await request(app).post('/link').send({ object_id: 'x' })).status).toBe(400);
    expect((await request(app).post('/link').send({ object_id: ID, campaign_id: CAMP })).status).toBe(404);
    tables = { 'FROM meas_object o JOIN meas_platform': [{ id: ID, side: 'organic' }] };
    expect((await request(app).post('/link').send({ object_id: ID, campaign_id: CAMP })).status).toBe(404); // no campaign
    tables = {
      'FROM meas_object o JOIN meas_platform': [{ id: ID, side: 'organic' }],
      'FROM campaigns': [{ id: CAMP, name: 'Spring', flight_start: '2026-11-01', flight_end: '2026-11-30' }],
    };
    const res = await request(app).post('/link').send({ object_id: ID, campaign_id: CAMP });
    expect(res.status).toBe(201);
    const ins = calls.find((c) => c.sql.includes('INSERT INTO meas_link'))!;
    expect(ins.sql).toContain("'manual'");
    expect(ins.params).toEqual([ID, 'organic_of', CAMP]);
  });
});
