import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
// Same rule as the real middleware: the named role, or admin, passes.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

import { playersRouter } from '../src/routes/players';
import { consentRouter } from '../src/routes/consent';
import { assetLinksRouter } from '../src/routes/assetLinks';

const app = express();
app.use(express.json());
app.use('/players', playersRouter);
app.use('/consent', consentRouter);
app.use('/asset-links', assetLinksRouter);

const ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [{ id: ID }] });
});

// Player names and consent records are about children. Volunteers may not read them.
describe.each([
  ['/players'],
  [`/players/${ID}`],
  [`/consent/${ID}`],
  ['/asset-links'],
])('GET %s', (path) => {
  it('refuses a volunteer', async () => {
    expect((await request(app).get(path).set('x-test-roles', 'volunteer')).status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('allows a marketing manager', async () => {
    expect((await request(app).get(path).set('x-test-roles', 'marketing_manager')).status).not.toBe(403);
  });
});
