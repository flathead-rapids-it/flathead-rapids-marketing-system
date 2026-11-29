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

const mockPublish = jest.fn();
const mockDiscard = jest.fn();
jest.mock('../src/publish', () => ({
  publishApproved: (...a: unknown[]) => mockPublish(...a),
  discardFile: (...a: unknown[]) => mockDiscard(...a),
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

describe('manual verdicts reach the rest of the system', () => {
  const row = { id: ID, file_id: 'f1', storage_key: 'uploads/s/f1/a.jpg', mime_type: 'image/jpeg', size_bytes: '123' };

  it('approve announces the file so the catalog picks it up', async () => {
    mockQuery.mockResolvedValue({ rows: [{ ...row, status: 'approved' }] });
    const res = await request(app).post(`/moderation/queue/${ID}/approve`).send({});
    expect(res.status).toBe(200);
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ file_id: 'f1', storage_key: row.storage_key }));
  });

  it('approve announces nothing when the item was not in review', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await request(app).post(`/moderation/queue/${ID}/approve`).send({});
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('reject deletes the file at once', async () => {
    mockQuery.mockResolvedValue({ rows: [{ ...row, status: 'rejected' }] });
    const res = await request(app).post(`/moderation/queue/${ID}/reject`).send({ note: 'no' });
    expect(res.status).toBe(200);
    expect(mockDiscard).toHaveBeenCalledWith(row.storage_key);
  });

  it('reject without a note deletes nothing', async () => {
    await request(app).post(`/moderation/queue/${ID}/reject`).send({});
    expect(mockDiscard).not.toHaveBeenCalled();
  });
});
