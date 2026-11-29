import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine';

const mockQuery = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('../src/publish', () => ({ publishApproved: jest.fn(), discardFile: jest.fn() }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = jest.fn(); },
  GetObjectCommand: class { constructor(public input: any) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: async (_c: unknown, cmd: any, opts: any) =>
    `https://signed/${cmd.input.Bucket}/${cmd.input.Key}?ttl=${opts.expiresIn}`,
}));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['marketing_manager'] };
    next();
  },
}));

import { moderationRouter } from '../src/routes/moderation';

const app = express();
app.use('/moderation', moderationRouter);

beforeEach(() => mockQuery.mockReset());

it('each queued item has a 5-minute link to the flagged file', async () => {
  mockQuery.mockResolvedValue({ rows: [{ id: 'm1', storage_key: 'uploads/s/f/a.jpg' }] });
  const res = await request(app).get('/moderation/queue');
  expect(res.body.data[0].preview_url).toBe('https://signed/quarantine/uploads/s/f/a.jpg?ttl=300');
});

it('a single item has one too', async () => {
  mockQuery.mockResolvedValue({ rows: [{ id: 'm1', storage_key: 'uploads/s/f/a.jpg' }] });
  const res = await request(app).get('/moderation/queue/m1');
  expect(res.body.preview_url).toContain('https://signed/quarantine/');
});

it('an old item without a file location has no link', async () => {
  mockQuery.mockResolvedValue({ rows: [{ id: 'm1', storage_key: null }] });
  const res = await request(app).get('/moderation/queue');
  expect(res.body.data[0].preview_url).toBeNull();
});
