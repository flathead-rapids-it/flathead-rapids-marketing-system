import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';

const mockQuery = jest.fn();
const mockEbSend = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = jest.fn(); },
  DeleteObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['marketing_manager'] };
    next();
  },
}));

import { assetsRouter } from '../src/routes/assets';

const app = express();
app.use(express.json());
app.use('/assets', assetsRouter);

const ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const sql = (n: number) => String(mockQuery.mock.calls[n][0]);
const params = (n: number) => mockQuery.mock.calls[n][1] as unknown[];

beforeEach(() => {
  jest.resetAllMocks();
  mockEbSend.mockResolvedValue({});
  mockQuery.mockImplementation(async (q: string) => {
    if (q.includes('COUNT(*)')) return { rows: [{ total: '0' }] };
    if (q.includes('UPDATE media_assets')) return { rows: [{ id: ID }] };
    return { rows: [] };
  });
});

describe('GET /assets: searching by tag (tags is JSONB)', () => {
  it('uses the JSONB "has any of" operator, not the array overlap operator', async () => {
    await request(app).get('/assets').query({ tags: 'goal,celebration' });
    expect(sql(0)).toContain('tags ?| $1');
    expect(sql(0)).not.toContain('tags &&');
  });

  it('passes the tags as a list, trimmed, with blanks removed', async () => {
    await request(app).get('/assets').query({ tags: ' goal , ,celebration,' });
    expect(params(0)[0]).toEqual(['goal', 'celebration']);
  });

  it('old portal (offset): counts with the same tag filter, so the total matches the page', async () => {
    await request(app).get('/assets').query({ tags: 'goal', offset: '0' });
    expect(sql(1)).toContain('COUNT(*)');
    expect(sql(1)).toContain('tags ?| $1');
    expect(params(1)).toEqual([['goal']]);
  });

  it('numbers placeholders correctly when several filters are combined', async () => {
    await request(app).get('/assets').query({ media_type: 'photo', tags: 'goal', q: 'cup' });
    expect(sql(0)).toContain('media_type = $1');
    expect(sql(0)).toContain('tags ?| $2');
    expect(sql(0)).toContain('title ILIKE $3');
    expect(params(0).slice(0, 3)).toEqual(['photo', ['goal'], '%cup%']);
  });

  it('filters by uploader name or email, matching typed wildcards literally', async () => {
    await request(app).get('/assets').query({ uploader: ' pat_%@x ' });
    expect(sql(0)).toContain('uploader_name ILIKE $1 OR uploader_contact ILIKE $1');
    expect(params(0)[0]).toBe('%pat\\_\\%@x%');
    expect(sql(0)).toContain('uploader_contact_kind');
  });

  it('adds no tag filter when none is asked for', async () => {
    await request(app).get('/assets');
    expect(sql(0)).not.toContain('?|');
  });

  it('never puts user text into the SQL itself', async () => {
    await request(app).get('/assets').query({ tags: "x'; DROP TABLE media_assets;--" });
    expect(sql(0)).not.toContain('DROP TABLE');
    expect(params(0)[0]).toEqual(["x'; DROP TABLE media_assets;--"]);
  });
});

// PATCH /assets/:id is tested against an in-memory database in library-d1.routes.test.ts.
