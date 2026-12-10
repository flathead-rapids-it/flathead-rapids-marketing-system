import express from 'express';
import request from 'supertest';
import sharp from 'sharp';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine';

const mockQuery = jest.fn();
const mockSend = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('../src/publish', () => ({ publishApproved: jest.fn(), discardFile: jest.fn() }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = (...a: unknown[]) => mockSend(...a); },
  GetObjectCommand: class { constructor(public input: any) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://signed/x' }));
// Like the real middleware: no sign-in, no answer.
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['marketing_manager'] };
    next();
  },
}));

import app from '../src/app';

const auth = { Authorization: 'Bearer x' };
const bigPhoto = () => sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#4a8' } }).jpeg({ quality: 95 }).toBuffer();
const body = (buf: Buffer) => ({ Body: { transformToByteArray: async () => new Uint8Array(buf) } });

beforeEach(() => {
  mockQuery.mockReset();
  mockSend.mockReset();
});

it('a preflight on the thumbnail route is 204 with no sign-in', async () => {
  const res = await request(app).options('/moderation/queue/m1/thumb').set('Origin', 'https://x').set('Access-Control-Request-Method', 'GET');
  expect(res.status).toBe(204);
});

it('a preflight on the queue is 204 too', async () => {
  expect((await request(app).options('/moderation/queue')).status).toBe(204);
});

it('the thumbnail route needs a sign-in', async () => {
  expect((await request(app).get('/moderation/queue/m1/thumb')).status).toBe(401);
});

it('returns a small JPEG made from the original', async () => {
  const original = await bigPhoto();
  mockQuery.mockResolvedValue({ rows: [{ storage_key: 'uploads/a.jpg', mime_type: 'image/jpeg' }] });
  mockSend.mockResolvedValue(body(original));
  const res = await request(app).get('/moderation/queue/m1/thumb').set(auth);
  expect(res.status).toBe(200);
  expect(res.body.content_type).toBe('image/jpeg');
  const jpeg = Buffer.from(res.body.data, 'base64');
  const meta = await sharp(jpeg).metadata();
  expect(Math.max(meta.width!, meta.height!)).toBe(480);
  expect(jpeg.length).toBeLessThan(original.length / 5);
  expect(res.headers['cache-control']).toContain('max-age=3600');
});

it('404 when the item is unknown', async () => {
  mockQuery.mockResolvedValue({ rows: [] });
  expect((await request(app).get('/moderation/queue/nope/thumb').set(auth)).status).toBe(404);
});

it('415 for a video, with no S3 read', async () => {
  mockQuery.mockResolvedValue({ rows: [{ storage_key: 'uploads/a.mp4', mime_type: 'video/mp4' }] });
  const res = await request(app).get('/moderation/queue/m1/thumb').set(auth);
  expect(res.status).toBe(415);
  expect(mockSend).not.toHaveBeenCalled();
});

it('415 when the bytes cannot be read as an image', async () => {
  mockQuery.mockResolvedValue({ rows: [{ storage_key: 'uploads/a.heic', mime_type: 'image/heic' }] });
  mockSend.mockResolvedValue(body(Buffer.from('not an image')));
  const res = await request(app).get('/moderation/queue/m1/thumb').set(auth);
  expect(res.status).toBe(415);
  expect(res.body.code).toBe('NO_THUMBNAIL');
});
