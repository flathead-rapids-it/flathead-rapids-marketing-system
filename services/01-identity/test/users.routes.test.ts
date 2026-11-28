import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
// Sign-in itself is tested in the auth package. Here every request is an admin.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['admin'] };
    next();
  },
}));

import { usersRouter } from '../src/routes/users';

const app = express();
app.use(express.json());
app.use('/users', usersRouter);

const ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const patch = (body: unknown) => request(app).patch(`/users/${ID}/roles`).send(body as object);

beforeEach(() => {
  jest.resetAllMocks();
  mockQuery.mockImplementation(async (_sql: string, params: unknown[]) => ({
    rows: [{ id: ID, email: 'a@b.org', display_name: 'A', roles: JSON.parse(params[0] as string) }],
  }));
});

describe('PATCH /users/:id/roles', () => {
  it('stores roles as JSON text (the column is JSONB) and returns them as a list', async () => {
    const res = await patch({ roles: ['marketing_manager', 'volunteer'] });

    expect(res.status).toBe(200);
    expect(mockQuery.mock.calls[0][1]).toEqual(['["marketing_manager","volunteer"]', ID]);
    expect(res.body.roles).toEqual(['marketing_manager', 'volunteer']);
  });

  it('never sends a raw JavaScript array to the database', async () => {
    await patch({ roles: ['admin'] });
    expect(typeof mockQuery.mock.calls[0][1][0]).toBe('string');
  });

  it('accepts an empty list (removes every role)', async () => {
    expect((await patch({ roles: [] })).status).toBe(200);
    expect(mockQuery.mock.calls[0][1][0]).toBe('[]');
  });

  it('drops a repeated role', async () => {
    await patch({ roles: ['admin', 'admin'] });
    expect(mockQuery.mock.calls[0][1][0]).toBe('["admin"]');
  });

  it.each([
    ['a role we do not have', { roles: ['root'] }],
    ['an empty-text role', { roles: [''] }],
    ['a number in the list', { roles: ['admin', 1] }],
    ['a string instead of a list', { roles: 'admin' }],
    ['an object instead of a list', { roles: { 0: 'admin' } }],
    ['null', { roles: null }],
    ['no roles field', {}],
    ['too many roles', { roles: ['admin', 'marketing_manager', 'volunteer', 'admin2'] }],
  ])('rejects %s with 400 and never touches the database', async (_label, body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('returns 404 for a user that does not exist', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect((await patch({ roles: ['admin'] })).status).toBe(404);
  });
});
