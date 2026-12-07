import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

// In-memory stand-in for the two tables.
type Row = Record<string, any>;
let setting: Row | null = null;
let audit: Row[] = [];
let failRead = false;
let failAudit = false;
let reads = 0;
const mockQuery = jest.fn(async (sql: string, p: any[] = []) => {
  if (sql.startsWith('SELECT') && sql.includes('upload_settings')) {
    reads += 1;
    if (failRead) throw Object.assign(new Error('boom'), { name: 'ConnError' });
    return { rows: setting ? [setting] : [] };
  }
  if (sql.startsWith('INSERT INTO upload_settings_audit')) {
    if (failAudit) throw new Error('audit down');
    audit.push({ old_value: p[1], new_value: p[2], changed_by: p[3], changed_by_name: p[4] });
    return { rows: [] };
  }
  if (sql.startsWith('INSERT INTO upload_settings')) {
    setting = { value: p[1], updated_by: p[2], updated_by_name: p[3], updated_at: new Date('2026-12-07T10:00:00Z') };
    return { rows: [] };
  }
  if (sql.startsWith('UPDATE upload_settings')) {
    if (setting) setting.value = p[1];
    return { rows: [] };
  }
  if (sql.startsWith('DELETE FROM upload_settings')) {
    setting = null;
    return { rows: [] };
  }
  throw new Error('unexpected SQL: ' + sql);
});
jest.mock('../src/db/client', () => ({ db: { query: (...a: any[]) => (mockQuery as any)(...a) } }));
const mockVerify = jest.fn();
jest.mock('@frys/auth-middleware', () => ({ verifyToken: (...a: unknown[]) => mockVerify(...a) }));

import { settingsRouter } from '../src/routes/settings';
import { CACHE_MS, identityRequired, resetSettingsCache } from '../src/settings';

const app = express();
app.use(express.json());
app.use('/settings', settingsRouter);

const ADMIN = { oid: 'a1', name: 'Ada Admin', email: 'ada@example.com', roles: ['admin'] };

beforeEach(() => {
  setting = null;
  audit = [];
  failRead = false;
  failAudit = false;
  reads = 0;
  resetSettingsCache();
  mockVerify.mockReset();
  delete process.env.REQUIRE_VERIFIED_CONTACT;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('settings API', () => {
  it('admin can read and toggle, and the change is audited with no email', async () => {
    mockVerify.mockResolvedValue(ADMIN);
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    const first = await request(app).get('/settings/verification').set('Authorization', 'Bearer t');
    expect(first.body).toMatchObject({ required: true, source: 'default' });

    const off = await request(app).put('/settings/verification').set('Authorization', 'Bearer t').send({ required: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ required: false, source: 'setting', updated_by_name: 'Ada Admin' });
    expect(audit).toEqual([{ old_value: 'true', new_value: 'false', changed_by: 'a1', changed_by_name: 'Ada Admin' }]);
    expect(JSON.stringify(audit)).not.toContain('@');
    expect(await identityRequired()).toBe(false);

    await request(app).put('/settings/verification').set('Authorization', 'Bearer t').send({ required: true });
    expect(await identityRequired()).toBe(true);
    expect(audit).toHaveLength(2);
  });

  it('a manager, a volunteer and no token are refused, and nothing changes', async () => {
    for (const roles of [['marketing_manager'], ['volunteer'], []]) {
      mockVerify.mockResolvedValue({ ...ADMIN, roles });
      const res = await request(app).put('/settings/verification').set('Authorization', 'Bearer t').send({ required: false });
      expect(res.status).toBe(403);
    }
    expect((await request(app).put('/settings/verification').send({ required: false })).status).toBe(401);
    mockVerify.mockRejectedValue(new Error('bad'));
    expect((await request(app).get('/settings/verification').set('Authorization', 'Bearer x')).status).toBe(401);
    expect(setting).toBeNull();
    expect(audit).toEqual([]);
  });

  it('rejects a body that is not a boolean', async () => {
    mockVerify.mockResolvedValue(ADMIN);
    const res = await request(app).put('/settings/verification').set('Authorization', 'Bearer t').send({ required: 'false' });
    expect(res.status).toBe(400);
  });

  it('undoes the change when the audit row cannot be written', async () => {
    mockVerify.mockResolvedValue(ADMIN);
    failAudit = true;
    const res = await request(app).put('/settings/verification').set('Authorization', 'Bearer t').send({ required: false });
    expect(res.status).toBe(500);
    expect(setting).toBeNull();
  });
});

describe('identityRequired', () => {
  it('uses the environment value when there is no row', async () => {
    expect(await identityRequired()).toBe(false);
    resetSettingsCache();
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    expect(await identityRequired()).toBe(true);
  });

  it('a stored row wins over the environment', async () => {
    setting = { value: 'false', updated_at: new Date() };
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    expect(await identityRequired()).toBe(false);
  });

  it('fails closed when the table cannot be read, and does not cache the failure', async () => {
    failRead = true;
    expect(await identityRequired()).toBe(true);
    failRead = false;
    expect(await identityRequired()).toBe(false);
  });

  it('reads the database at most once per 30 seconds', async () => {
    const t0 = 1_000_000;
    await identityRequired(process.env, t0);
    await identityRequired(process.env, t0 + CACHE_MS - 1);
    expect(reads).toBe(1);
    setting = { value: 'true', updated_at: new Date() };
    expect(await identityRequired(process.env, t0 + CACHE_MS)).toBe(true);
    expect(reads).toBe(2);
  });
});
