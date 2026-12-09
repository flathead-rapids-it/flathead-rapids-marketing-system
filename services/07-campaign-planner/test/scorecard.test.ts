import express from 'express';
import request from 'supertest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

jest.mock('@frys/auth-middleware', () => ({
  ...jest.requireActual('@frys/auth-middleware'),
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: '00000000-0000-4000-8000-0000000000aa', roles: String(req.headers['x-test-roles'] ?? 'marketing_manager').split(',').filter(Boolean) };
    next();
  },
}));

import { createObjectivesRouter } from '../src/objectives/router';
import { scoreKpi, windowFor } from '../src/objectives/scorecard';
import { analyticsClient, type AnalyticsAnswer, type AnalyticsClient } from '../src/objectives/analytics-client';

const NOPE = '99999999-9999-4999-8999-999999999999';
const ctx = { start: '2027-01-01', today: '2027-01-11' };

describe('scoreKpi (the on-track rule)', () => {
  const k = (o: object = {}) => ({ target_value: 100, target_by: null as string | null, period: 'objective', ...o });
  const v = (value: number | null, availability = 'ok') => ({ value, availability });
  it.each([
    ['no target', k({ target_value: null }), v(5), 'no_target', null],
    ['met', k(), v(100), 'met', 1],
    ['over target', k(), v(150), 'met', 1.5],
    ['no deadline and short', k(), v(40), 'behind', 0.4],
    ['ahead of the clock (10 of 20 days used, 60%)', k({ target_by: '2027-01-21' }), v(60), 'on_track', 0.6],
    ['behind the clock', k({ target_by: '2027-01-21' }), v(40), 'behind', 0.4],
    ['a week target that is short', k({ period: 'week', target_by: '2027-01-21' }), v(99), 'behind', 0.99],
    ['value pending', k(), v(null, 'pending'), 'pending', null],
    ['value not available', k(), v(null, 'na'), 'unavailable', null],
    ['zero target with a value', k({ target_value: 0 }), v(3), 'met', 1],
  ])('%s', (_n, kpi, r, status, pct) => {
    const out = scoreKpi(kpi as any, r, ctx);
    expect(out.status).toBe(status);
    expect(out.pct).toBe(pct);
  });
  it('a missing reading is unavailable, never zero', () => {
    expect(scoreKpi({ target_value: 100, target_by: null, period: 'objective' }, undefined, ctx)).toEqual({ status: 'unavailable', pct: null });
  });
});

describe('windowFor', () => {
  it('whole life runs from the start to today, or to the end date when it is past; week and month roll back', () => {
    expect(windowFor('objective', '2027-01-01', null, '2027-03-01')).toEqual({ from: '2027-01-01', to: '2027-03-01' });
    expect(windowFor('objective', '2027-01-01', '2027-02-01', '2027-03-01')).toEqual({ from: '2027-01-01', to: '2027-02-01' });
    expect(windowFor('week', '2027-01-01', null, '2027-03-07')).toEqual({ from: '2027-03-01', to: '2027-03-07' });
    expect(windowFor('month', '2027-01-01', null, '2027-03-30')).toEqual({ from: '2027-03-01', to: '2027-03-30' });
  });
});

describe('analytics client', () => {
  const ans = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('reads cards and signups, treats 404 as nothing measured, and never throws', async () => {
    const ok = await analyticsClient('https://a.test/analytics/v1', ans(200, { cards: [{ metric: 'reach', current: { value: 5, availability: 'ok' } }], signups: { total: 3, by_source: { manual: 3 } } })).numbers(NOPE, ['reach'], { from: '2027-01-01', to: '2027-01-02' }, 'Bearer x');
    expect(ok).toEqual({ ok: true, numbers: { cards: { reach: { value: 5, availability: 'ok' } }, signups: { total: 3, by_source: { manual: 3 } } } });
    expect((await analyticsClient('https://a.test', ans(404, {})).numbers(NOPE, [], { from: 'a', to: 'b' }, 'Bearer x')).ok).toBe(true);
    expect(await analyticsClient('https://a.test', ans(500, {})).numbers(NOPE, [], { from: 'a', to: 'b' }, 'Bearer x')).toEqual({ ok: false, message: 'Analytics answered 500' });
    expect((await analyticsClient('https://a.test', (async () => { throw new TypeError('x'); }) as any).numbers(NOPE, [], { from: 'a', to: 'b' }, 'Bearer x')).ok).toBe(false);
    expect((await analyticsClient(undefined).numbers(NOPE, [], { from: 'a', to: 'b' }, 'Bearer x')).ok).toBe(false);
  });
});

describe('GET /objectives/:id/scorecard', () => {
  let pg: PGlite;
  let app: express.Express;
  const asked: { metrics: string[]; range: { from: string; to: string }; auth: string }[] = [];
  let answer: AnalyticsAnswer;
  const analytics: AnalyticsClient = { numbers: async (_id, metrics, range, auth) => { asked.push({ metrics, range, auth }); return answer; } };
  const db = { query: (t: string, p?: unknown[]) => pg.query(t, p as any[]) as Promise<any> };
  const call = (method: 'get' | 'post' | 'patch', path: string, body?: object) => {
    const r = request(app)[method](`/objectives${path}`).set('authorization', 'Bearer tok');
    return body ? r.send(body) : r;
  };

  beforeAll(async () => {
    pg = new PGlite();
    for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
    app = express();
    app.use(express.json());
    app.use('/objectives', createObjectivesRouter({ db: db as any, studio: {} as any, publisher: {} as any, analytics, authConfig: { tenantId: 't', clientId: 'c' } }));
  });
  afterAll(() => pg.close());
  beforeEach(() => {
    asked.length = 0;
    answer = { ok: true, numbers: { cards: { reach: { value: 150, availability: 'ok', basis: 'sum_of_items', may_double_count: true, as_of: '2027-01-10' }, likes: { value: 9, availability: 'ok' } }, signups: { total: 40, by_source: { manual: 40 } } } };
  });

  const make = async () => {
    const o = (await call('post', '', { name: 'S', objective_type: 'signups', goal_statement: 'g', start_date: '2027-01-01', kpis: [
      { metric: 'signups', label: 'Signups', is_primary: true, target_value: 100, target_by: '2999-01-01' },
      { metric: 'reach', label: 'Reach' },
      { metric: 'likes', label: 'Likes', target_value: 5, period: 'week' },
    ] })).body;
    return o.id as string;
  };

  it('answers each KPI against its target, with the reach note, and calls Analytics once per window with the caller token', async () => {
    const id = await make();
    const res = await call('get', `/${id}/scorecard`);
    expect(res.status).toBe(200);
    expect(res.body.analytics_ok).toBe(true);
    const by = Object.fromEntries(res.body.data.map((c: any) => [c.metric, c]));
    expect(res.body.data[0].metric).toBe('signups'); // primary first
    expect(by.signups).toMatchObject({ value: 40, target: 100, pct: 0.4, status: 'on_track', availability: 'ok', by_source: { manual: 40 } });
    expect(by.reach).toMatchObject({ value: 150, status: 'no_target', may_double_count: true });
    expect(by.reach.note).toMatch(/counted twice/);
    expect(by.likes).toMatchObject({ value: 9, status: 'met', period: 'week' });
    expect(asked).toHaveLength(2); // whole life, and the last 7 days
    expect(asked.every((a) => a.auth === 'Bearer tok')).toBe(true);
    expect(asked.flatMap((a) => a.metrics)).not.toContain('signups'); // signups come from signup_events, not Meta
  });

  it('when Analytics is down every card says so and the answer is still 200', async () => {
    const id = await make();
    answer = { ok: false, message: 'Analytics answered 500' };
    const res = await call('get', `/${id}/scorecard`);
    expect(res.status).toBe(200);
    expect(res.body.analytics_ok).toBe(false);
    expect(res.body.data.every((c: any) => c.status === 'unavailable' && c.availability === 'error' && c.value === null && c.error)).toBe(true);
  });

  it('an objective with no KPIs is an empty list, an unknown one is 404, a bad date is 400, and a preflight needs no sign-in', async () => {
    const empty = (await call('post', '', { name: 'E', objective_type: 'custom', goal_statement: 'g', start_date: '2027-01-01' })).body.id;
    expect((await call('get', `/${empty}/scorecard`)).body).toMatchObject({ data: [], analytics_ok: true });
    expect((await call('get', `/${NOPE}/scorecard`)).status).toBe(404);
    expect((await call('get', `/${empty}/scorecard?from=soon`)).status).toBe(400);
    expect((await request(app).options(`/objectives/${NOPE}/scorecard`)).status).toBe(204);
    expect((await request(app).get(`/objectives/${NOPE}/scorecard`)).status).toBe(401);
  });
});
