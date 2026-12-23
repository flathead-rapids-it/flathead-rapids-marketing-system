import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const ME = 'a1b2c3d4-0000-4000-8000-00000000aaaa';
let roles: string[] = ['marketing_manager'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (req.headers.authorization !== 'Bearer ok') return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: ME, name: 'Sam Signed', email: 'sam@x.org', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));
jest.mock('../src/db/client', () => ({ db: { query: jest.fn() } }));

import { createFeedbackRouter } from '../src/routes/feedback';
import { cleanAction, cleanContext, cleanEntry, cleanText, cleanUrl, CONTEXT_MAX_BYTES, ENTRIES_PER_HOUR, likeEscape, MESSAGE_MAX } from '../src/feedback';

const ID = '11111111-2222-4333-8444-555555555555';
let recent = 0;
let exists = true;
const sql: { sql: string; params?: unknown[] }[] = [];
const db = {
  query: jest.fn(async (s: string, params?: unknown[]) => {
    sql.push({ sql: s, params });
    if (/COUNT/.test(s)) return { rows: [{ n: recent }] };
    if (/INSERT/.test(s)) return { rows: [{ id: ID }] };
    if (/SELECT id FROM feedback_entries/.test(s)) return { rows: exists ? [{ id: ID }] : [] };
    if (/FROM feedback_entries e WHERE e.id/.test(s)) return { rows: exists ? [{ id: ID, status: 'new', context: {} }] : [] };
    return { rows: [] };
  }),
};
const app = () => {
  const a = express();
  a.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));
  a.use(express.json());
  a.use('/feedback', createFeedbackRouter(db as any));
  return a;
};
const auth = { Authorization: 'Bearer ok' };

beforeEach(() => {
  jest.clearAllMocks();
  sql.length = 0;
  roles = ['marketing_manager'];
  recent = 0;
  exists = true;
});

describe('cleaning', () => {
  it('drops control characters, secrets and long random strings, and caps length', () => {
    expect(cleanText('a\u0000b\u202Ec', 50)).toBe('abc');
    expect(cleanText('hi Bearer abc.def-ghi', 50)).toBe('hi Bearer [removed]');
    expect(cleanText('token=abc123 and password: hunter2', 80)).toBe('token=[removed] and password=[removed]');
    expect(cleanText(`x ${'A'.repeat(50)}`, 50)).toBe('x [removed]');
    expect(cleanText('eyJhbGciOi.eyJzdWIiOiIx.abc', 50)).toBe('[removed]');
    expect(cleanText('word '.repeat(100), 10)).toHaveLength(10);
    expect(cleanText(5, 10)).toBe('');
  });
  it('keeps path and query of a page, drops origin, hash and sign-in values', () => {
    expect(cleanUrl('https://p.example/library/?asset=abc&token=SECRET#frag')).toBe('/library/?asset=abc&token=[removed]');
    expect(cleanUrl('javascript:alert(1)')).not.toMatch(/^javascript/);
    expect(cleanUrl(42)).toBe('');
  });
  it('keeps only listed context fields, caps lists to 20 and the whole to the byte cap', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ path: `/p${i}/`, at: Date.now() }));
    const c = cleanContext({ evil: '<script>', pages: many, viewport: { w: 390, h: 800 }, api_failures: [{ method: 'GET', path: '/x/y?token=abc', status: 500, ms: 12, body: 'SECRET' }] }) as any;
    expect(c.evil).toBeUndefined();
    expect(c.pages).toHaveLength(20);
    expect(c.pages.at(-1).path).toBe('/p49/');
    expect(c.api_failures[0]).toEqual({ method: 'GET', path: '/x/y', status: 500, ms: 12, at: null });
    const big = Array.from({ length: 20 }, () => ({ message: 'm'.repeat(200), at: Date.now() }));
    const c2 = cleanContext({ errors: big, console_errors: big, clicks: big, pages: big.map(() => ({ path: '/'.padEnd(300, 'a') })) });
    expect(Buffer.byteLength(JSON.stringify(c2))).toBeLessThanOrEqual(CONTEXT_MAX_BYTES);
  });
  it('rejects empty, too long and unknown-mood entries; contact_ok is false unless exactly true', () => {
    expect(cleanEntry({ message: '   ' }).ok).toBe(false);
    expect(cleanEntry({ message: 'x'.repeat(MESSAGE_MAX + 1) }).ok).toBe(false);
    expect(cleanEntry({ message: 'hi', mood: 'angry' }).ok).toBe(false);
    const r = cleanEntry({ message: 'hi', mood: 'good', contact_ok: 'yes', context: { page_url: '/library/?asset=1' } });
    expect(r.ok && r.entry.contact_ok).toBe(false);
    expect(r.ok && r.entry.page_url).toBe('/library/?asset=1');
  });
  it('accepts only http(s) links without spaces or credentials, and known statuses', () => {
    expect(cleanAction({ status: 'actioned', link: 'https://github.com/o/r/pull/1' }).ok).toBe(true);
    expect(cleanAction({ status: 'actioned', link: 'javascript:alert(1)' }).ok).toBe(false);
    expect(cleanAction({ status: 'actioned', link: 'https://u:p@x.org/' }).ok).toBe(false);
    expect(cleanAction({ status: 'done' }).ok).toBe(false);
    expect(likeEscape('50%_a\\')).toBe('50\\%\\_a\\\\');
  });
});

describe('POST /feedback', () => {
  it('needs a sign-in', async () => {
    expect((await request(app()).post('/feedback').send({ message: 'hi' })).status).toBe(401);
  });
  it('any signed-in role may send; who is sent comes from the sign-in, not the body', async () => {
    roles = ['volunteer'];
    const r = await request(app()).post('/feedback').set(auth).send({ message: 'Nice', user_oid: 'evil', user_email: 'evil@x', context: { user: 'evil' } });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ id: ID });
    const ins = sql.find((s) => /INSERT INTO feedback_entries/.test(s.sql))!;
    expect(ins.params![0]).toBe(ME);
    expect(ins.params![2]).toBe('sam@x.org');
    expect(JSON.stringify(ins.params)).not.toContain('evil');
  });
  it(`answers 429 after ${ENTRIES_PER_HOUR} entries in an hour and writes nothing`, async () => {
    recent = ENTRIES_PER_HOUR;
    const r = await request(app()).post('/feedback').set(auth).send({ message: 'again' });
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    expect(sql.some((s) => /INSERT/.test(s.sql))).toBe(false);
  });
  it('answers 400 for an empty message', async () => {
    expect((await request(app()).post('/feedback').set(auth).send({ message: '' })).status).toBe(400);
  });
  it('a database failure answers 500 without the text', async () => {
    db.query.mockRejectedValueOnce(new Error('boom SECRET'));
    const r = await request(app()).post('/feedback').set(auth).send({ message: 'hi' });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('SECRET');
  });
});

describe('admin routes', () => {
  const calls: [string, string][] = [
    ['get', '/feedback'],
    ['get', `/feedback/${ID}`],
    ['post', `/feedback/${ID}/actions`],
  ];
  it.each(calls)('%s %s: 401 without a sign-in, 403 for a manager, ok for an admin', async (m, path) => {
    const a = app();
    const send = (h: Record<string, string>) => (request(a) as any)[m](path).set(h).send({ status: 'triaged' });
    expect((await send({})).status).toBe(401);
    expect((await send(auth)).status).toBe(403);
    roles = ['admin'];
    expect([200, 201]).toContain((await send(auth)).status);
  });
  it('lists with a status filter that cannot inject, and escapes search wildcards', async () => {
    roles = ['admin'];
    expect((await request(app()).get("/feedback?status=new'%20OR%201=1").set(auth)).status).toBe(400);
    await request(app()).get('/feedback?status=actioned&q=50%25_').set(auth);
    const s = sql.at(-1)!;
    expect(s.sql).toContain("t.status = 'actioned'");
    expect(s.params![0]).toBe('%50\\%\\_%');
  });
  it('an action is appended with the admin as actor; a bad status, link or id is refused', async () => {
    roles = ['admin'];
    const ok = await request(app()).post(`/feedback/${ID}/actions`).set(auth).send({ status: 'actioned', action_taken: 'Fixed', link: 'https://github.com/o/r/pull/9' });
    expect(ok.status).toBe(201);
    const ins = sql.find((s) => /INSERT INTO feedback_actions/.test(s.sql))!;
    expect(ins.sql).toContain("'user'");
    expect(ins.params).toEqual([ID, ME, 'Sam Signed', 'actioned', 'Fixed', 'https://github.com/o/r/pull/9']);
    expect((await request(app()).post(`/feedback/${ID}/actions`).set(auth).send({ status: 'nope' })).status).toBe(400);
    expect((await request(app()).post(`/feedback/${ID}/actions`).set(auth).send({ status: 'wont_do', link: 'ftp://x' })).status).toBe(400);
    expect((await request(app()).post('/feedback/not-an-id/actions').set(auth).send({ status: 'triaged' })).status).toBe(404);
    exists = false;
    expect((await request(app()).post(`/feedback/${ID}/actions`).set(auth).send({ status: 'triaged' })).status).toBe(404);
  });
  it('no route changes or deletes a row', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/feedback.ts'), 'utf8');
    expect(src).not.toMatch(/UPDATE\s+\w+\s+SET|DELETE\s+FROM/i);
  });
});

describe('preflight', () => {
  it.each([['/feedback'], [`/feedback/${ID}`], [`/feedback/${ID}/actions`]])('OPTIONS %s answers 204 before any sign-in check', async (p) => {
    const r = await request(app()).options(p);
    expect(r.status).toBe(204);
    expect(sql).toHaveLength(0);
  });
});
