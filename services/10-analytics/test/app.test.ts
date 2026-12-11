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

const db = {
  query: async (sql: string) => {
    if (sql.includes('FROM meas_platform')) return { rows: [{ platform: 'facebook', side: 'organic', display_name: 'Facebook', enabled: false }] };
    if (sql.includes('FROM meas_account')) return { rows: [{ id: 'x', platform: 'facebook', platform_account_id: '1', display_name: 'Page', currency: null, status: 'active' }] };
    return { rows: [] };
  },
};
const app = createApp({ db });

describe('analytics API skeleton', () => {
  beforeEach(() => { roles = ['marketing_manager']; });

  it('GET /health needs no sign-in', async () => {
    roles = [];
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'analytics' });
  });

  it('a preflight OPTIONS answers 2xx with no sign-in', async () => {
    roles = [];
    expect((await request(app).options('/overview')).status).toBe(204);
    expect((await request(app).options('/objects/x/series')).status).toBe(204);
    expect((await request(app).options('/baselines')).status).toBe(204);
    for (const p of ['/objectives/x', '/objectives/x/items', '/objectives/x/signups', '/objectives/x/signups/y']) expect((await request(app).options(p)).status).toBe(204);
    expect((await request(app).get('/overview')).status).toBe(401);
  });

  it('GET /registry returns 38 metrics, dimensions and platforms with accounts', async () => {
    const res = await request(app).get('/registry');
    expect(res.status).toBe(200);
    expect(res.body.metrics).toHaveLength(38);
    expect(res.body.dimensions).toHaveLength(20);
    expect(res.body.platforms[0].accounts).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toMatch(/credential_ref/);
    expect(res.headers['cache-control']).toBe('private, max-age=60');
  });

  it('GET /registry refuses a caller with no sign-in or no role', async () => {
    roles = [];
    expect((await request(app).get('/registry')).status).toBe(401);
    roles = ['viewer'];
    expect((await request(app).get('/registry')).status).toBe(403);
  });
});
