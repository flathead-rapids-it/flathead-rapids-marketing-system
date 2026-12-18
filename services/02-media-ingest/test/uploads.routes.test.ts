import express from 'express';
import request from 'supertest';

// ---- Environment must be set before the router module is loaded.
process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine-bucket';
process.env.AWS_S3_STAGING_BUCKET = 'staging-bucket';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';
process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

// ---- Mocks: no database, no AWS, no network.
const mockQuery = jest.fn();
const mockS3Send = jest.fn();
const mockEbSend = jest.fn();
const mockVerify = jest.fn();
const mockPresign = jest.fn();
const mockSha = jest.fn();

// The runtime switch table has its own tests (settings.test.ts). Here: no row, so the env default applies.
jest.mock('../src/db/client', () => ({
  db: { query: (sql: string, ...a: unknown[]) => (String(sql).includes('upload_settings') ? { rows: [] } : mockQuery(sql, ...a)) },
}));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = (...a: unknown[]) => mockS3Send(...a); },
  PutObjectCommand: class { constructor(public input: unknown) {} },
  HeadObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: (...a: unknown[]) => mockPresign(...a) }));
jest.mock('@frys/media-meta', () => ({ sha256OfObject: (...a: unknown[]) => mockSha(...a) }));
jest.mock('@frys/auth-middleware', () => ({ verifyToken: (...a: unknown[]) => mockVerify(...a) }));

import { uploadsRouter } from '../src/routes/uploads';
import { resetSettingsCache } from '../src/settings';

const app = express();
app.use(express.json());
app.use('/uploads', uploadsRouter);

const OWNER_OID = 'a1b2c3d4-0000-4000-8000-00000000aaaa';
const OTHER_OID = 'a1b2c3d4-0000-4000-8000-00000000bbbb';
const SESSION_ID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const FILE_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const FUTURE = new Date(Date.now() + 3600_000).toISOString();

type Session = { id: string; user_id: string | null; status: string; expires_at: string };
const anonSession: Session = { id: SESSION_ID, user_id: null, status: 'open', expires_at: FUTURE };
const userSession: Session = { ...anonSession, user_id: OWNER_OID };

const fileRow = (over: Record<string, unknown> = {}) => ({
  id: FILE_ID,
  session_id: SESSION_ID,
  original_name: 'goal.jpg',
  mime_type: 'image/jpeg',
  size_bytes: '1000',
  storage_key: `uploads/${SESSION_ID}/${FILE_ID}/goal.jpg`,
  status: 'uploading',
  ...over,
});

/** Wire the fake database. Anything the test does not set gets a sensible default. */
function setDb(opts: { session?: Session | null; fileCount?: number; file?: ReturnType<typeof fileRow> | null; flipped?: boolean; assets?: unknown[]; moderation?: unknown[] } = {}) {
  const { session = anonSession, fileCount = 0, file = null, flipped = true, assets = [], moderation = [] } = opts;
  mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('FROM media_assets')) return { rows: assets };
    if (sql.includes('FROM moderation_results')) return { rows: moderation };
    if (sql.includes('FROM upload_sessions')) return { rows: session ? [session] : [] };
    if (sql.includes('COUNT(*)')) return { rows: [{ n: fileCount }] };
    if (sql.includes('INSERT INTO uploaded_files')) return { rows: [] };
    if (sql.includes('FROM uploaded_files WHERE id')) return { rows: file ? [file] : [] };
    if (sql.includes("SET status = 'complete'")) return { rows: flipped && file ? [{ ...file, status: 'complete', duplicate_of_asset_id: params?.[2] ?? null }] : [] };
    if (sql.includes("SET status = 'failed'")) return { rows: [] };
    throw new Error('unexpected SQL: ' + sql);
  });
}

const sqlCalls = () => mockQuery.mock.calls.map((c) => String(c[0]));
const publishedEvents = () => mockEbSend.mock.calls.map((c) => (c[0] as any).input.Entries[0]);
const presignedInput = () => (mockPresign.mock.calls[0][1] as any).input;

beforeEach(() => {
  resetSettingsCache();
  jest.resetAllMocks();
  mockPresign.mockResolvedValue('https://signed.example/upload');
  mockEbSend.mockResolvedValue({});
  mockSha.mockResolvedValue('a'.repeat(64));
  mockVerify.mockRejectedValue(new Error('invalid token'));
  setDb();
});

describe('POST /uploads/:id/files', () => {
  const body = { name: 'goal.jpg', mime_type: 'image/jpeg', size_bytes: 1000 };

  it('anonymous session: returns a signed URL pointing at the QUARANTINE bucket', async () => {
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ upload_url: 'https://signed.example/upload', method: 'PUT', headers: { 'Content-Type': 'image/jpeg' } });
    expect(presignedInput()).toMatchObject({ Bucket: 'quarantine-bucket', ContentType: 'image/jpeg', ContentLength: 1000 });
    expect(presignedInput().Key).toMatch(new RegExp(`^uploads/${SESSION_ID}/[0-9a-f-]{36}/goal\\.jpg$`));
    expect(sqlCalls().some((s) => s.includes('INSERT INTO uploaded_files'))).toBe(true);
  });

  it('signed-in owner: returns a URL for the STAGING bucket', async () => {
    setDb({ session: userSession });
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });

    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).set('Authorization', 'Bearer good').send(body);

    expect(res.status).toBe(201);
    expect(presignedInput().Bucket).toBe('staging-bucket');
  });

  it('user-owned session with no token: 401, nothing signed or stored', async () => {
    setDb({ session: userSession });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);

    expect(res.status).toBe(401);
    expect(mockPresign).not.toHaveBeenCalled();
    expect(sqlCalls().some((s) => s.includes('INSERT INTO uploaded_files'))).toBe(false);
  });

  it('user-owned session with someone else\'s token: 403 (cannot bypass moderation)', async () => {
    setDb({ session: userSession });
    mockVerify.mockResolvedValue({ oid: OTHER_OID, roles: ['volunteer'] });

    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).set('Authorization', 'Bearer other').send(body);

    expect(res.status).toBe(403);
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it('rejects an unsupported type with 415', async () => {
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send({ ...body, mime_type: 'application/pdf' });
    expect(res.status).toBe(415);
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it('rejects an oversized photo with 413', async () => {
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send({ ...body, size_bytes: 60 * 1024 * 1024 });
    expect(res.status).toBe(413);
  });

  it('stops at 20 files per session with 429', async () => {
    setDb({ fileCount: 20 });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);
    expect(res.status).toBe(429);
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it('returns 410 for an expired session', async () => {
    setDb({ session: { ...anonSession, expires_at: new Date(Date.now() - 1000).toISOString() } });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);
    expect(res.status).toBe(410);
  });

  it('returns 410 for a session that is not open', async () => {
    setDb({ session: { ...anonSession, status: 'complete' } });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);
    expect(res.status).toBe(410);
  });

  it('returns 404 for an unknown session', async () => {
    setDb({ session: null });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).send(body);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-UUID id without touching the database', async () => {
    const res = await request(app).post(`/uploads/not-a-uuid/files`).send(body);
    expect(res.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('sanitises a hostile filename in the S3 key', async () => {
    await request(app).post(`/uploads/${SESSION_ID}/files`).send({ ...body, name: '../../etc/passwd' });
    expect(presignedInput().Key).toMatch(/\/passwd$/);
    expect(presignedInput().Key).not.toContain('..');
  });
});

describe('POST /uploads/:id/files/:fileId/complete', () => {
  const url = `/uploads/${SESSION_ID}/files/${FILE_ID}/complete`;

  it('anonymous: verifies the object, then publishes media.uploaded.anonymous once', async () => {
    setDb({ file: fileRow() });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });

    const res = await request(app).post(url);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('complete');
    expect((mockS3Send.mock.calls[0][0] as any).input).toEqual({ Bucket: 'quarantine-bucket', Key: fileRow().storage_key });
    const events = publishedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ Source: 'frys.ingest', DetailType: 'media.uploaded.anonymous', EventBusName: 'frys-events' });
    expect(JSON.parse(events[0].Detail)).toEqual({
      file_id: FILE_ID,
      session_id: SESSION_ID,
      storage_key: fileRow().storage_key,
      mime_type: 'image/jpeg',
      size_bytes: 1000,
      content_sha256: 'a'.repeat(64),
    });
  });

  const ASSET_ID = '11111111-2222-4333-8444-555555555555';

  it('same bytes as a Library photo: no event, no new asset, the uploader hears "already have it"', async () => {
    setDb({ file: fileRow(), assets: [{ id: ASSET_ID, keeper_id: null }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });

    const res = await request(app).post(url);

    expect(res.status).toBe(200);
    expect(res.body.already_have).toBe(true);
    expect(publishedEvents()).toHaveLength(0);
    const update = mockQuery.mock.calls.find((c) => String(c[0]).includes("SET status = 'complete'"))!;
    expect(update[1]).toEqual([FILE_ID, 'a'.repeat(64), ASSET_ID]);
  });

  it('same bytes as a hidden copy: links to the copy that stays visible', async () => {
    const KEEPER = '99999999-2222-4333-8444-555555555555';
    setDb({ file: fileRow(), assets: [{ id: ASSET_ID, keeper_id: KEEPER }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    await request(app).post(url);
    const update = mockQuery.mock.calls.find((c) => String(c[0]).includes("SET status = 'complete'"))!;
    expect(update[1][2]).toBe(KEEPER);
  });

  it('never points at a deleted keeper: the keeper must be active', async () => {
    setDb({ file: fileRow(), assets: [{ id: ASSET_ID, keeper_id: null }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    await request(app).post(url);
    const q = sqlCalls().find((s) => s.includes('FROM media_assets a'))!;
    expect(q).toContain("k.status = 'active'");
  });

  it('same bytes as a file waiting in Moderation: no event, no second review item', async () => {
    setDb({ file: fileRow(), moderation: [{ status: 'manual_review' }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url);
    expect(res.body.already_have).toBe(true);
    expect(publishedEvents()).toHaveLength(0);
  });

  it('same bytes as an automatic rejection: no event, and the uploader is told honestly', async () => {
    setDb({ file: fileRow(), moderation: [{ status: 'rejected', reviewed_by: null }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url);
    expect(res.status).toBe(200);
    expect(res.body.rejected_before).toBe(true);
    expect(res.body.already_have).toBeUndefined();
    expect(publishedEvents()).toHaveLength(0);
  });

  it('same bytes as a rejection by a person: the upload goes through as new', async () => {
    setDb({ file: fileRow(), moderation: [{ status: 'rejected', reviewed_by: 'a-reviewer-id' }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url);
    expect(res.status).toBe(200);
    expect(res.body.rejected_before).toBeUndefined();
    expect(publishedEvents()).toHaveLength(1);
  });

  it('never sends the Library photo id to the uploader', async () => {
    setDb({ file: fileRow(), assets: [{ id: ASSET_ID, keeper_id: null }] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url);
    expect(res.body.already_have).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(ASSET_ID);
  });

  it('a failed same-bytes lookup falls back to a normal upload', async () => {
    setDb({ file: fileRow() });
    const base = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(async (sql: string, p?: unknown[]) => {
      if (String(sql).includes('FROM media_assets a')) throw new Error('permission denied for table media_assets');
      return base(sql, p);
    });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url);
    expect(res.status).toBe(200);
    expect(publishedEvents()).toHaveLength(1);
  });

  it('a hash failure never blocks the upload', async () => {
    setDb({ file: fileRow() });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    mockSha.mockRejectedValue(new Error('S3 down'));
    const res = await request(app).post(url);
    expect(res.status).toBe(200);
    const events = publishedEvents();
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].Detail).content_sha256).toBeUndefined();
  });

  it('videos are not hashed here (they can be 2 GB)', async () => {
    setDb({ file: fileRow({ mime_type: 'video/mp4' }) });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    await request(app).post(url);
    expect(mockSha).not.toHaveBeenCalled();
  });

  it('signed-in owner: checks the staging bucket and publishes media.uploaded.authenticated with user_id', async () => {
    setDb({ session: userSession, file: fileRow() });
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });

    const res = await request(app).post(url).set('Authorization', 'Bearer good');

    expect(res.status).toBe(200);
    expect((mockS3Send.mock.calls[0][0] as any).input.Bucket).toBe('staging-bucket');
    const [event] = publishedEvents();
    expect(event.DetailType).toBe('media.uploaded.authenticated');
    expect(JSON.parse(event.Detail).user_id).toBe(OWNER_OID);
  });

  it('carries the uploader saved on the session into the event', async () => {
    const metadata = { uploader_name: 'Pat Smith', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com', event: 'Game' };
    setDb({ session: { ...anonSession, metadata } as any, file: fileRow() });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    await request(app).post(url);
    expect(JSON.parse(publishedEvents()[0].Detail)).toMatchObject({ uploader_name: 'Pat Smith', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com' });
    expect(JSON.parse(publishedEvents()[0].Detail)).not.toHaveProperty('event');
  });

  it('returns 409 and publishes nothing when the file never arrived', async () => {
    setDb({ file: fileRow() });
    mockS3Send.mockRejectedValue(new Error('NotFound'));

    const res = await request(app).post(url);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_RECEIVED');
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('marks the file failed and publishes nothing when the size does not match', async () => {
    setDb({ file: fileRow() });
    mockS3Send.mockResolvedValue({ ContentLength: 999 });

    const res = await request(app).post(url);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SIZE_MISMATCH');
    expect(sqlCalls().some((s) => s.includes("SET status = 'failed'"))).toBe(true);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('is idempotent: an already-complete file returns 200 with no S3 check and no second event', async () => {
    setDb({ file: fileRow({ status: 'complete' }) });

    const res = await request(app).post(url);

    expect(res.status).toBe(200);
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('does not publish when a concurrent request already completed the file', async () => {
    setDb({ file: fileRow(), flipped: false });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });

    const res = await request(app).post(url);

    expect(res.status).toBe(200);
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('returns 404 for a file that is not in this session', async () => {
    setDb({ file: null });
    const res = await request(app).post(url);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-UUID file id', async () => {
    const res = await request(app).post(`/uploads/${SESSION_ID}/files/nope/complete`);
    expect(res.status).toBe(404);
  });

  it('enforces session ownership on complete too (403 for another user)', async () => {
    setDb({ session: userSession, file: fileRow() });
    mockVerify.mockResolvedValue({ oid: OTHER_OID, roles: ['volunteer'] });

    const res = await request(app).post(url).set('Authorization', 'Bearer other');

    expect(res.status).toBe(403);
    expect(mockEbSend).not.toHaveBeenCalled();
  });
});

describe('POST /uploads (create session)', () => {
  // The fake database echoes the INSERT parameters back as the new row.
  beforeEach(() => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO upload_sessions')) return { rows: [{ id: SESSION_ID, user_id: params[0], source: params[1], metadata: params[2] }] };
      throw new Error('unexpected SQL: ' + sql);
    });
  });

  const create = (token?: string, body: object = {}) => {
    const r = request(app).post('/uploads');
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send(body);
  };

  it('no token: anonymous session', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    expect(res.body.user_id).toBeNull();
  });

  it.each([['volunteer'], ['marketing_manager'], ['admin']])('valid token with the %s role: session belongs to the user', async (role) => {
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: [role] });
    const res = await create('good');
    expect(res.body.user_id).toBe(OWNER_OID);
  });

  it('valid token but NO team role: treated as anonymous, so files are still moderated', async () => {
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: [] });
    const res = await create('good');
    expect(res.status).toBe(201);
    expect(res.body.user_id).toBeNull();
  });

  it('valid token with only an unknown role: treated as anonymous', async () => {
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['intern', 'Reader'] });
    expect((await create('good')).body.user_id).toBeNull();
  });

  it('invalid token: anonymous, not an error', async () => {
    const res = await create('forged');
    expect(res.status).toBe(201);
    expect(res.body.user_id).toBeNull();
  });

  it('ignores a client-supplied source and always records web', async () => {
    const res = await create(undefined, { source: 'email' });
    expect(res.body.source).toBe('web');
  });

  it('a no-role user cannot add files to a team session (403, no bypass)', async () => {
    setDb({ session: userSession });
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: [] });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).set('Authorization', 'Bearer good').send({ name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 1000 });
    expect(res.status).toBe(401);
    expect(mockPresign).not.toHaveBeenCalled();
  });
});

describe('POST /uploads with REQUIRE_VERIFIED_CONTACT', () => {
  const SECRET = 'test-secret';
  beforeEach(() => {
    process.env.UPLOAD_IDENTITY_SECRET = SECRET;
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO upload_sessions')) return { rows: [{ id: SESSION_ID, user_id: params[0], source: params[1], metadata: JSON.parse(params[2] as string) }] };
      throw new Error('unexpected SQL: ' + sql);
    });
  });
  afterEach(() => {
    delete process.env.REQUIRE_VERIFIED_CONTACT;
  });
  beforeEach(resetSettingsCache);
  const { signToken } = require('../src/identity');
  const good = () => signToken(SECRET, 'email', 'pat@example.com').token;

  it('flag off: anonymous still works, and forged uploader fields are dropped', async () => {
    const res = await request(app).post('/uploads').send({ metadata: { uploader_name: 'Evil', event: 'Game' } });
    expect(res.status).toBe(201);
    expect(res.body.metadata).toEqual({ event: 'Game' });
  });

  it('flag on: no token is refused and nothing is stored', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    const res = await request(app).post('/uploads').send({ name: 'Pat' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('VERIFY_REQUIRED');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('flag on: forged or expired token is refused', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    const expired = signToken(SECRET, 'email', 'a@b.co', Date.now() - 100 * 24 * 3600_000).token;
    for (const t of ['abc.def', signToken('wrong-key', 'email', 'a@b.co').token, expired]) {
      expect((await request(app).post('/uploads').send({ name: 'Pat', verified_token: t })).status).toBe(401);
    }
  });

  it('flag on: valid token without a name is refused', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    const res = await request(app).post('/uploads').send({ verified_token: good() });
    expect(res.body.code).toBe('NAME_REQUIRED');
  });

  it('flag on: valid token and name are stored with the session', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    const res = await request(app).post('/uploads').send({ name: '  Pat  Smith ', verified_token: good(), metadata: { uploader_contact: 'forged@x.co' } });
    expect(res.status).toBe(201);
    expect(res.body.metadata).toEqual({ uploader_name: 'Pat Smith', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com' });
  });

  it('a signed-in team member is recorded from their Microsoft account', async () => {
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'], name: 'Sam Staff', email: 'Sam@FlatheadRapids.com' });
    const res = await request(app).post('/uploads').set('Authorization', 'Bearer good').send({ metadata: { uploader_name: 'forged' } });
    expect(res.body.metadata).toEqual({ uploader_name: 'Sam Staff', uploader_contact_kind: 'email', uploader_contact: 'sam@flatheadrapids.com' });
  });

  it('flag on: a team member needs no token', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });
    const res = await request(app).post('/uploads').set('Authorization', 'Bearer good').send({});
    expect(res.status).toBe(201);
  });
});

describe('team upload with moderate: true (opt-in)', () => {
  const modSession = { ...userSession, metadata: { moderate: true, uploader_name: 'Sam Staff', uploader_contact_kind: 'email', uploader_contact: 'sam@flatheadrapids.com' } } as any;
  const url = `/uploads/${SESSION_ID}/files/${FILE_ID}/complete`;

  it('create: moderate true from a team member is stored, and the session still has their user_id', async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => ({ rows: [{ id: SESSION_ID, user_id: params[0], source: params[1], metadata: params[2] }] }));
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'], name: 'Sam Staff', email: 'sam@flatheadrapids.com' });
    const res = await request(app).post('/uploads').set('Authorization', 'Bearer good').send({ moderate: true });
    expect(res.body.user_id).toBe(OWNER_OID);
    expect(JSON.parse(res.body.metadata)).toMatchObject({ moderate: true, uploader_name: 'Sam Staff', uploader_contact: 'sam@flatheadrapids.com' });
  });

  it('create: without the flag nothing changes (no moderate key); a string "true" does not count', async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => ({ rows: [{ id: SESSION_ID, user_id: params[0], source: params[1], metadata: params[2] }] }));
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });
    for (const body of [{}, { moderate: 'true' }, { metadata: { moderate: true } }]) {
      const res = await request(app).post('/uploads').set('Authorization', 'Bearer good').send(body);
      expect(JSON.parse(res.body.metadata)).not.toHaveProperty('moderate');
    }
  });

  it('create: an anonymous caller cannot set moderate (it is dropped)', async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => ({ rows: [{ id: SESSION_ID, user_id: params[0], source: params[1], metadata: params[2] }] }));
    const res = await request(app).post('/uploads').send({ moderate: true });
    expect(res.body.user_id).toBeNull();
    expect(JSON.parse(res.body.metadata)).not.toHaveProperty('moderate');
  });

  it('files: gives a URL for the QUARANTINE bucket', async () => {
    setDb({ session: modSession });
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });
    const res = await request(app).post(`/uploads/${SESSION_ID}/files`).set('Authorization', 'Bearer good').send({ name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 1000 });
    expect(res.status).toBe(201);
    expect(presignedInput().Bucket).toBe('quarantine-bucket');
  });

  it('files: still only the owner may add files (no token 401, other user 403)', async () => {
    setDb({ session: modSession });
    const body = { name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 1000 };
    expect((await request(app).post(`/uploads/${SESSION_ID}/files`).send(body)).status).toBe(401);
    mockVerify.mockResolvedValue({ oid: OTHER_OID, roles: ['volunteer'] });
    expect((await request(app).post(`/uploads/${SESSION_ID}/files`).set('Authorization', 'Bearer x').send(body)).status).toBe(403);
  });

  it('complete: checks quarantine and publishes media.uploaded.anonymous with the uploader, so Moderation gets it', async () => {
    setDb({ session: modSession, file: fileRow() });
    mockVerify.mockResolvedValue({ oid: OWNER_OID, roles: ['volunteer'] });
    mockS3Send.mockResolvedValue({ ContentLength: 1000 });
    const res = await request(app).post(url).set('Authorization', 'Bearer good');
    expect(res.status).toBe(200);
    expect((mockS3Send.mock.calls[0][0] as any).input.Bucket).toBe('quarantine-bucket');
    const [event] = publishedEvents();
    expect(event.DetailType).toBe('media.uploaded.anonymous');
    expect(JSON.parse(event.Detail)).toMatchObject({ uploader_name: 'Sam Staff', uploader_contact: 'sam@flatheadrapids.com' });
  });
});
