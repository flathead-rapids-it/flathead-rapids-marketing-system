import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['marketing_manager'] };
    next();
  },
}));

import { moderationRouter } from '../src/routes/moderation';

const app = express();
app.use(express.json());
app.use('/moderation', moderationRouter);

const ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const REVIEWER = 'a1b2c3d4-0000-4000-8000-00000000aaaa';
const sql = () => String(mockQuery.mock.calls[0][0]);
const params = () => mockQuery.mock.calls[0][1] as unknown[];

beforeEach(() => {
  jest.resetAllMocks();
  mockQuery.mockResolvedValue({ rows: [{ id: ID, status: 'approved' }] });
});

describe('manual review updates updated_at itself (no trigger on Aurora DSQL)', () => {
  it('approve sets updated_at and records the reviewer by oid', async () => {
    const res = await request(app).post(`/moderation/queue/${ID}/approve`).send({ note: 'fine' });
    expect(res.status).toBe(200);
    expect(sql()).toMatch(/status = 'approved'/);
    expect(sql()).toMatch(/updated_at = NOW\(\)/);
    expect(params()).toEqual([REVIEWER, 'fine', ID]);
  });

  it('reject sets updated_at and requires a note', async () => {
    const res = await request(app).post(`/moderation/queue/${ID}/reject`).send({ note: 'not ok' });
    expect(res.status).toBe(200);
    expect(sql()).toMatch(/status = 'rejected'/);
    expect(sql()).toMatch(/updated_at = NOW\(\)/);

    mockQuery.mockClear();
    expect((await request(app).post(`/moderation/queue/${ID}/reject`).send({})).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('only changes an item that is waiting for manual review', async () => {
    await request(app).post(`/moderation/queue/${ID}/approve`).send({});
    expect(sql()).toMatch(/status = 'manual_review'/);
  });

  it('returns 404 when the item is not in manual review', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect((await request(app).post(`/moderation/queue/${ID}/approve`).send({})).status).toBe(404);
  });
});
