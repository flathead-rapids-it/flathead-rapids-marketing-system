import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'oid-1', email: 'a@b.org', name: 'Ana', roles: ['volunteer'] };
    next();
  },
}));

import { authRouter } from '../src/routes/auth';

const app = express();
app.use('/auth', authRouter);

it('GET /auth/me returns the signed-in user', async () => {
  const res = await request(app).get('/auth/me');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ id: 'oid-1', email: 'a@b.org', display_name: 'Ana', roles: ['volunteer'] });
});

it.each(['/auth/login', '/auth/callback'])('%s no longer exists (no client secret, no open redirect)', async (path) => {
  expect((await request(app).get(path)).status).toBe(404);
});

it('POST /auth/logout no longer exists', async () => {
  expect((await request(app).post('/auth/logout')).status).toBe(404);
});
