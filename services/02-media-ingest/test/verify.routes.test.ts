import express from 'express';
import request from 'supertest';

process.env.UPLOAD_IDENTITY_SECRET = 'test-secret';

// A tiny in-memory table stands in for the database.
type Row = Record<string, any>;
let table: Row[] = [];
const mockQuery = jest.fn(async (sql: string, p: any[]) => {
  if (sql.includes('COUNT(*)') && sql.includes('contact = $1')) return { rows: [{ n: table.filter((r) => r.contact === p[0]).length }] };
  if (sql.includes('COUNT(*)') && sql.includes('ip_hash = $1')) return { rows: [{ n: table.filter((r) => r.ip_hash === p[0]).length }] };
  if (sql.includes('upload_settings')) return { rows: [] };
  if (sql.startsWith('INSERT')) {
    table.push({ id: p[0], kind: p[1], contact: p[2], code_hash: p[3], ip_hash: p[4], expires_at: p[5], attempts: 0, used: false });
    return { rows: [] };
  }
  if (sql.includes('SELECT * FROM contact_verifications')) return { rows: table.filter((r) => r.id === p[0]) };
  if (sql.includes('attempts = attempts + 1')) {
    const r = table.find((x) => x.id === p[0]);
    if (!r || r.attempts >= p[1] || r.used) return { rows: [] };
    r.attempts += 1;
    return { rows: [{ attempts: r.attempts }] };
  }
  if (sql.includes('SET used = TRUE')) {
    const r = table.find((x) => x.id === p[0] && !x.used);
    if (!r) return { rows: [] };
    r.used = true;
    return { rows: [{ id: r.id }] };
  }
  throw new Error('unexpected SQL: ' + sql);
});
jest.mock('../src/db/client', () => ({ db: { query: (...a: any[]) => (mockQuery as any)(...a) } }));

import { createVerifyRouter, LIMIT_PER_CONTACT } from '../src/routes/verify';
import { resetSettingsCache } from '../src/settings';
import { SenderNotConfigured } from '../src/senders';
import { normalizeEmail, normalizePhone, signToken, verifyContactToken } from '../src/identity';

let sent: { kind: string; to: string; code: string }[] = [];
let failWith: Error | null = null;
const fake = async (kind: any, to: string, code: string) => {
  if (failWith) throw failWith;
  sent.push({ kind, to, code });
};
const app = express();
app.use(express.json());
app.use('/verify', createVerifyRouter(fake));

beforeEach(() => {
  resetSettingsCache();
  table = [];
  sent = [];
  failWith = null;
  process.env.SMS_ENABLED = 'false';
});

describe('contact cleanup', () => {
  it('lower-cases emails and rejects junk', () => {
    expect(normalizeEmail(' Pat@Example.COM ')).toBe('pat@example.com');
    expect(normalizeEmail('no-at-sign')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull();
  });
  it('turns US numbers into E.164', () => {
    expect(normalizePhone('(406) 555-0134')).toBe('+14065550134');
    expect(normalizePhone('1 406 555 0134')).toBe('+14065550134');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('token', () => {
  it('round-trips, and rejects tampering, a wrong key and expiry', () => {
    const { token } = signToken('k', 'email', 'a@b.co', 1000);
    expect(verifyContactToken('k', token, 2000)).toMatchObject({ k: 'email', c: 'a@b.co' });
    expect(verifyContactToken('other', token, 2000)).toBeNull();
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ k: 'email', c: 'x@y.co', exp: 9e15 })).toString('base64url');
    expect(verifyContactToken('k', `${forged}.${sig}`, 2000)).toBeNull();
    expect(verifyContactToken('k', `${body}.`, 2000)).toBeNull();
    expect(verifyContactToken('k', token, 1000 + 91 * 24 * 3600_000)).toBeNull();
  });
});

describe('POST /verify/start and /check', () => {
  const start = (body: object) => request(app).post('/verify/start').send(body);

  it('sends a code, stores only its hash, and issues a token on the right code', async () => {
    const res = await start({ email: 'Pat@Example.com' });
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('pat@example.com');
    expect(sent[0].code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(table)).not.toContain(sent[0].code); // not stored in plain text

    const ok = await request(app).post('/verify/check').send({ id: res.body.id, code: sent[0].code });
    expect(ok.status).toBe(200);
    expect(verifyContactToken('test-secret', ok.body.token)).toMatchObject({ k: 'email', c: 'pat@example.com' });

    const again = await request(app).post('/verify/check').send({ id: res.body.id, code: sent[0].code });
    expect(again.status).toBe(410); // a code works once
  });

  it('allows 5 wrong tries, then locks even the right code', async () => {
    const { body } = await start({ email: 'a@b.co' });
    const wrong = sent[0].code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await request(app).post('/verify/check').send({ id: body.id, code: wrong })).status).toBe(400);
    const locked = await request(app).post('/verify/check').send({ id: body.id, code: sent[0].code });
    expect(locked.status).toBe(429);
  });

  it('refuses an expired code', async () => {
    const { body } = await start({ email: 'a@b.co' });
    table[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await request(app).post('/verify/check').send({ id: body.id, code: sent[0].code })).status).toBe(410);
  });

  it('limits sends per email', async () => {
    for (let i = 0; i < LIMIT_PER_CONTACT; i++) expect((await start({ email: 'a@b.co' })).status).toBe(201);
    expect((await start({ email: 'a@b.co' })).status).toBe(429);
    expect(sent).toHaveLength(LIMIT_PER_CONTACT);
  });

  it('limits sends per IP', async () => {
    for (let i = 0; i < 20; i++) expect((await start({ email: `u${i}@b.co` }).set('x-forwarded-for', '9.9.9.9')).status).toBe(201);
    expect((await start({ email: 'u99@b.co' }).set('x-forwarded-for', '9.9.9.9')).status).toBe(429);
    expect((await start({ email: 'u99@b.co' }).set('x-forwarded-for', '8.8.8.8')).status).toBe(201);
  });

  it('rejects a bad email, and phone while SMS is off', async () => {
    expect((await start({ email: 'nope' })).status).toBe(400);
    expect((await start({ phone: '4065550134' })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it('sends text codes only when SMS is on, with the number in E.164', async () => {
    process.env.SMS_ENABLED = 'true';
    const res = await start({ phone: '(406) 555-0134' });
    expect(res.status).toBe(201);
    expect(sent[0]).toMatchObject({ kind: 'phone', to: '+14065550134' });
    const ok = await request(app).post('/verify/check').send({ id: res.body.id, code: sent[0].code });
    expect(verifyContactToken('test-secret', ok.body.token)).toMatchObject({ k: 'phone', c: '+14065550134' });
  });

  it('answers 503 when the sender is not set up, and 502 on a send failure, without leaking the contact', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    failWith = new SenderNotConfigured('x');
    expect((await start({ email: 'secret.person@b.co' })).status).toBe(503);
    failWith = new Error('boom secret.person@b.co');
    expect((await start({ email: 'secret.person@b.co' })).status).toBe(502);
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret.person');
    spy.mockRestore();
  });
});

describe('GET /verify/options', () => {
  it('says whether the contact is required and whether text is offered', async () => {
    process.env.REQUIRE_VERIFIED_CONTACT = 'true';
    process.env.SMS_ENABLED = 'true';
    expect((await request(app).get('/verify/options')).body).toEqual({ required: true, email: true, phone: true });
    delete process.env.REQUIRE_VERIFIED_CONTACT;
  });
});
