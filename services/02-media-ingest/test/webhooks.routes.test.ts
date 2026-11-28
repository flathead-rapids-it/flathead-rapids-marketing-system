import express from 'express';
import request from 'supertest';

process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine-bucket';
process.env.AWS_S3_STAGING_BUCKET = 'staging-bucket';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';
process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
const SECRET = 's'.repeat(40);
process.env.INGEST_WEBHOOK_SECRET = SECRET;

const mockQuery = jest.fn();
const mockS3Send = jest.fn();
const mockEbSend = jest.fn();

jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = (...a: unknown[]) => mockS3Send(...a); },
  PutObjectCommand: class { constructor(public input: unknown) {} },
  HeadObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }));
jest.mock('@frys/auth-middleware', () => ({ verifyToken: jest.fn() }));

import { uploadsRouter } from '../src/routes/uploads';

const app = express();
app.use(express.json());
app.use('/uploads', uploadsRouter);

const events = () => mockEbSend.mock.calls.map((c) => (c[0] as any).input.Entries[0]);
const sql = () => mockQuery.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  jest.resetAllMocks();
  process.env.INGEST_WEBHOOK_SECRET = SECRET;
  mockEbSend.mockResolvedValue({});
  mockS3Send.mockResolvedValue({ ContentLength: 2048, ContentType: 'image/jpeg' });
  let n = 0;
  mockQuery.mockImplementation(async (q: string) => {
    if (q.includes('SELECT 1 FROM uploaded_files')) return { rows: [] };
    if (q.includes('INSERT INTO upload_sessions')) return { rows: [{ id: 'sess-1' }] };
    if (q.includes('INSERT INTO uploaded_files')) return { rows: [{ id: `file-${++n}` }] };
    throw new Error('unexpected SQL: ' + q);
  });
});

const email = { from: 'parent@example.com', subject: 'Photos', attachments: [{ name: 'a.jpg', s3_key: 'inbound/email/m1/a.jpg' }] };
const sms = { from: '+14065550100', s3_key: 'inbound/sms/m1/a.jpg' };

describe.each([
  ['/uploads/email-ingest', email],
  ['/uploads/sms-ingest', sms],
])('%s authentication', (url, body) => {
  it('rejects a request with no secret (401) and does nothing', async () => {
    const res = await request(app).post(url).send(body);
    expect(res.status).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('rejects a wrong secret (401)', async () => {
    const res = await request(app).post(url).set('X-Webhook-Secret', 'nope').send(body);
    expect(res.status).toBe(401);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('refuses everything (503) when the server has no secret configured', async () => {
    delete process.env.INGEST_WEBHOOK_SECRET;
    const res = await request(app).post(url).set('X-Webhook-Secret', 'anything').send(body);
    expect(res.status).toBe(503);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('accepts the right secret', async () => {
    const res = await request(app).post(url).set('X-Webhook-Secret', SECRET).send(body);
    expect(res.status).toBe(201);
  });
});

describe('email-ingest', () => {
  const post = (b: unknown) => request(app).post('/uploads/email-ingest').set('X-Webhook-Secret', SECRET).send(b as object);

  it('reads size and type from S3, not from the caller, and publishes an ANONYMOUS event', async () => {
    mockS3Send.mockResolvedValue({ ContentLength: 5000, ContentType: 'image/png' });
    const res = await post({ ...email, attachments: [{ name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 1, s3_key: 'inbound/email/m1/a.jpg' }] });

    expect(res.status).toBe(201);
    expect((mockS3Send.mock.calls[0][0] as any).input).toEqual({ Bucket: 'quarantine-bucket', Key: 'inbound/email/m1/a.jpg' });
    const insert = mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO uploaded_files'))!;
    expect(insert[1][3]).toBe(5000); // size from S3, not the caller's "1"
    const [event] = events();
    expect(event.DetailType).toBe('media.uploaded.anonymous');
    expect(JSON.parse(event.Detail)).toMatchObject({ storage_key: 'inbound/email/m1/a.jpg', size_bytes: 5000 });
  });

  it('rejects a key outside inbound/email/ and never touches S3', async () => {
    const res = await post({ ...email, attachments: [{ s3_key: 'uploads/other/file.jpg' }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOTHING_ACCEPTED');
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('rejects a key from the other channel', async () => {
    const res = await post({ ...email, attachments: [{ s3_key: 'inbound/sms/m1/a.jpg' }] });
    expect(res.status).toBe(400);
  });

  it('rejects a key for a file that is not in the bucket', async () => {
    mockS3Send.mockRejectedValue(new Error('NotFound'));
    const res = await post(email);
    expect(res.status).toBe(400);
    expect(res.body.rejected[0].reason).toMatch(/No such file/);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('rejects a file whose real type is not media, even if the caller says it is', async () => {
    mockS3Send.mockResolvedValue({ ContentLength: 100, ContentType: 'application/pdf' });
    const res = await post({ ...email, attachments: [{ s3_key: 'inbound/email/m1/a.jpg', mime_type: 'application/pdf' }] });
    expect(res.status).toBe(400);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('rejects an oversized photo', async () => {
    mockS3Send.mockResolvedValue({ ContentLength: 60 * 1024 * 1024, ContentType: 'image/jpeg' });
    const res = await post(email);
    expect(res.status).toBe(400);
  });

  it('skips a file that was already ingested (a replayed webhook makes no second event)', async () => {
    mockQuery.mockImplementation(async (q: string) => {
      if (q.includes('SELECT 1 FROM uploaded_files')) return { rows: [{ '?column?': 1 }] };
      throw new Error('should not write: ' + q);
    });
    const res = await post(email);
    expect(res.status).toBe(400);
    expect(res.body.rejected[0].reason).toBe('Already ingested');
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('accepts the good files and reports the bad ones', async () => {
    const res = await post({
      ...email,
      attachments: [
        { s3_key: 'inbound/email/m1/good.jpg' },
        { s3_key: '../../etc/passwd' },
        { s3_key: 'inbound/email/m1/good2.jpg' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.files).toHaveLength(2);
    expect(res.body.rejected).toHaveLength(1);
    expect(events()).toHaveLength(2);
  });

  it('requires an attachments array', async () => {
    expect((await post({ from: 'x' })).status).toBe(400);
    expect((await post({ attachments: [] })).status).toBe(400);
    expect(sql().some((q) => q.includes('INSERT'))).toBe(false);
  });

  it('only looks at the first 20 attachments', async () => {
    const attachments = Array.from({ length: 30 }, (_, i) => ({ s3_key: `inbound/email/m1/${i}.jpg` }));
    const res = await post({ ...email, attachments });
    expect(res.status).toBe(201);
    expect(res.body.files).toHaveLength(20);
  });
});

describe('sms-ingest', () => {
  const post = (b: unknown) => request(app).post('/uploads/sms-ingest').set('X-Webhook-Secret', SECRET).send(b as object);

  it('ingests one file as source sms and publishes an anonymous event', async () => {
    const res = await post(sms);
    expect(res.status).toBe(201);
    expect(mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO upload_sessions'))![1][0]).toBe('sms');
    expect(events()[0].DetailType).toBe('media.uploaded.anonymous');
  });

  it('rejects a key under the email prefix', async () => {
    expect((await post({ ...sms, s3_key: 'inbound/email/x.jpg' })).status).toBe(400);
  });

  it('rejects a missing key', async () => {
    expect((await post({ from: '+1' })).status).toBe(400);
  });
});
