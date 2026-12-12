import request from 'supertest';
import { addDays, daysBetween, previousRange, yearAgo, yoyRange } from '../src/rollup/dates';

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

describe('yearAgo and yoyRange', () => {
  it('moves a date back one year', () => {
    expect(yearAgo('2026-12-09')).toBe('2025-12-09');
    expect(yearAgo('2026-01-01')).toBe('2025-01-01');
    expect(yearAgo('2026-03-31')).toBe('2025-03-31');
  });
  it('29 February becomes 28 February, from either side of the leap year', () => {
    expect(yearAgo('2024-02-29')).toBe('2023-02-28');
    expect(yearAgo('2028-02-29')).toBe('2027-02-28');
    expect(yearAgo('2025-03-01')).toBe('2024-03-01'); // a leap February sits between, the date still matches
  });
  it('keeps the number of days for N = 1, 7, 28, 30, 90, also across a leap day', () => {
    for (const n of [1, 7, 28, 30, 90]) {
      for (const to of ['2026-12-11', '2026-03-01', '2024-03-01', '2024-02-29', '2025-02-28', '2026-01-31']) {
        const from = addDays(to, -(n - 1));
        const y = yoyRange(from, to);
        expect(daysBetween(y.from, y.to) + 1).toBe(n);
        expect(y.from).toBe(yearAgo(from));
      }
    }
  });
  it('a range ending on a month end starts and ends on the same dates a year back', () => {
    expect(yoyRange('2026-12-01', '2026-12-31')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(yoyRange('2026-02-01', '2026-02-28')).toEqual({ from: '2025-02-01', to: '2025-02-28' });
    expect(yoyRange('2024-02-23', '2024-03-02')).toEqual({ from: '2023-02-23', to: '2023-03-03' }); // same 9 days
  });
  it('the previous period is the same number of days right before', () => {
    expect(previousRange('2026-12-05', '2026-12-11')).toEqual({ from: '2026-11-28', to: '2026-12-04' });
  });
});

const calls: string[] = [];
let rows: any[] = [];
const db = {
  query: async (sql: string, params?: unknown[]) => {
    calls.push(sql);
    if (sql.includes('AS first_day')) return { rows: [{ metric: 'views', first_day: '2025-01-13' }, { metric: 'reach', first_day: '2026-12-01' }] };
    if (sql.includes('FROM meas_obs_daily d') && sql.includes('JOIN meas_object o ON o.id = d.object_id') && sql.includes('o.platform, o.object_type')) {
      const [from, to] = params as string[];
      return { rows: rows.filter((r) => r.day >= from && r.day <= to) };
    }
    return { rows: [] };
  },
};
const app = createApp({ db });

const daily = (o: Record<string, unknown>) => ({
  object_id: '11111111-1111-4111-8111-111111111111', metric: 'views', day: '2026-12-01', value: '10', availability: 'ok', currency: null,
  platform: 'instagram', object_type: 'post', title: 'Kickoff', permalink: null, published_at: '2026-11-30T20:00:00Z',
  attrs: {}, status: 'active', settled_at: null, side: 'organic', ...o,
});

describe('overview compare=prev,yoy', () => {
  beforeEach(() => { roles = ['marketing_manager']; calls.length = 0; rows = []; });

  it('adds the year-ago range, each card\'s year-ago value and change, and the first day of each metric', async () => {
    rows = [
      daily({ day: '2026-12-02', value: '50' }), // current
      daily({ day: '2026-11-26', value: '25' }), // previous period
      daily({ day: '2025-12-03', value: '40' }), // a year ago
    ];
    const res = await request(app).get('/overview?from=2026-12-01&to=2026-12-07&compare=prev,yoy');
    expect(res.status).toBe(200);
    expect(res.body.yoy).toEqual({ from: '2025-12-01', to: '2025-12-07' });
    expect(res.body.previous).toEqual({ from: '2026-11-24', to: '2026-11-30' });
    const views = res.body.cards[0];
    expect(views.yoy.value).toBe(40);
    expect(views.yoy_delta).toMatchObject({ abs: 10, pct: 25, tone: 'good' });
    expect(views.delta).toMatchObject({ abs: 25, pct: 100 });
    expect(res.body.first_days).toEqual({ views: '2025-01-13', reach: '2026-12-01' });
  });

  it('a year with no numbers gives a null change, never 0', async () => {
    rows = [daily({ day: '2026-12-02', value: '50' })];
    const res = await request(app).get('/overview?from=2026-12-01&to=2026-12-07&compare=yoy');
    const views = res.body.cards[0];
    expect(res.body.previous).toBeNull();
    expect(views.yoy.value).toBeNull();
    expect(views.yoy_delta).toBeNull();
  });

  it('a year-ago value of 0 has a change in numbers but no percent', async () => {
    rows = [daily({ day: '2026-12-02', value: '50' }), daily({ day: '2025-12-03', value: '0' })];
    const res = await request(app).get('/overview?from=2026-12-01&to=2026-12-07&compare=yoy');
    expect(res.body.cards[0].yoy_delta).toMatchObject({ abs: 50, pct: null });
  });

  it('without yoy there is no yoy range and no extra query', async () => {
    const res = await request(app).get('/overview?from=2026-12-01&to=2026-12-07');
    expect(res.body.yoy).toBeNull();
    expect(res.body.cards[0].yoy).toBeUndefined();
    expect(calls.some((c) => c.includes('AS first_day'))).toBe(false);
  });

  it('refuses a bad compare value', async () => {
    expect((await request(app).get('/overview?from=2026-12-01&to=2026-12-07&compare=prev,week')).status).toBe(400);
    expect((await request(app).get('/overview?from=2026-12-01&to=2026-12-07&compare=none,yoy')).status).toBe(400);
  });

  it('a preflight OPTIONS with compare answers 204 with no sign-in', async () => {
    roles = [];
    expect((await request(app).options('/overview?compare=prev,yoy')).status).toBe(204);
    expect((await request(app).options('/objectives/22222222-2222-4222-8222-222222222222?compare=prev,yoy')).status).toBe(204);
    expect((await request(app).get('/overview?compare=prev,yoy')).status).toBe(401);
  });
});
