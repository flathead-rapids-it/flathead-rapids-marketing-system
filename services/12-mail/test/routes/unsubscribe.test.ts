// The public unsubscribe routes: no sign-in, per address, GET never writes, undo has limits, rate limited.
import { api, countRows, mkAddress, mkFamily, mkPerson } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';
import { resetRateLimits } from '../../src/lib/ratelimit';
import { signToken } from '../../src/lib/token';

const db = useTestDb();
const clock = useFakeClock('2026-12-13T12:00:00Z');

const K1 = { kid: 'k1', key: 'first-test-key-first-test-key' };
const K2 = { kid: 'k2', key: 'second-test-key-second-test-key' };
const SEND = '66666666-7777-4888-8999-000000000000';
const ORIGIN = 'https://upload.flatheadrapids.com';
const saved = { ...process.env };

beforeEach(() => {
  process.env.MAIL_SEND_MODE = 'dryrun';
  process.env.MAIL_TOKEN_KEY = JSON.stringify(K1);
  process.env.MAIL_TOKEN_KEY_PREVIOUS = JSON.stringify({ kid: 'none', key: '' });
  resetRateLimits();
});
afterAll(() => { process.env = saved; });

const tokenFor = (cp: string, sendId?: string) => signToken({ purpose: 'unsub', contactPointId: cp, sendId });
const GET = (t: string) => api().get(`/public/unsubscribe/${t}`);
const ONE_CLICK = (t: string) => api().post(`/public/unsubscribe/${t}`).type('form').send('List-Unsubscribe=One-Click');
const OPT_OUT = (t: string, body: unknown) => api().post(`/public/unsubscribe/${t}/opt-out`).send(body as any);
const UNDO = (t: string) => api().post(`/public/unsubscribe/${t}/undo`).send({});
const rows = async () => (await db.store().query('SELECT * FROM mail_suppressions ORDER BY created_at, id')).rows;
const insertRow = (cp: string, norm: string, scope: string, source: string) =>
  db.store().query(`INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code) VALUES ('email', $1, $2, $3, $4, 'not_asked')`, [norm, cp, scope, source]);

async function oneAddress(email = EMAILS.jane) {
  const p = await mkPerson(FAMILY.jane);
  const a = (await mkAddress(p.id, email)).data;
  return { person: p, cp: a.contact_point_id as string, token: tokenFor(a.contact_point_id) };
}

describe('GET: what the page shows', () => {
  it('shows a masked address, the state and the reasons, and never the whole address', async () => {
    const { token } = await oneAddress();
    const r = await GET(token);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ address_masked: 'j***@example.com', state: 'subscribed', can_undo: false });
    expect(r.body.data.reasons.map((x: any) => x.code)).toEqual(['too_many', 'not_relevant', 'child_left', 'never_signed_up', 'other', 'prefer_not_to_say']);
    expect(JSON.stringify(r.body)).not.toContain('jane.doe');
  });

  it('SCANNER: opening the link any number of times (GET and HEAD) writes nothing', async () => {
    const { token } = await oneAddress();
    for (let i = 0; i < 5; i++) {
      expect((await GET(token)).status).toBe(200);
      expect((await api().head(`/public/unsubscribe/${token}`)).status).toBe(200);
    }
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
    expect(await countRows(db.store(), 'mail_contact_events')).toBe(0);
    expect((await GET(token)).body.data.state).toBe('subscribed');
  });

  it('answers every kind of bad token with the same 404', async () => {
    const { cp, token } = await oneAddress();
    const [kid, body, sig] = token.split('.');
    const stranger = signToken({ purpose: 'unsub', contactPointId: '99999999-9999-4999-8999-999999999999' }); // good signature, no such address
    const wrongKey = signToken({ purpose: 'unsub', contactPointId: cp }, [{ kid: 'k1', key: 'not-the-real-key-not-the-real-key' }]);
    const answers = [];
    for (const t of ['garbage', `${kid}.${body}.${sig.slice(0, -2)}AA`, stranger, wrongKey, 'k1..']) {
      const r = await GET(t);
      answers.push([r.status, JSON.stringify(r.body)]);
    }
    expect(new Set(answers.map((a) => a[1])).size).toBe(1);
    expect(answers[0][0]).toBe(404);
    expect(answers.every((a) => a[0] === 404)).toBe(true);
  });

  it('sends no-store, no-referrer and noindex headers', async () => {
    const { token } = await oneAddress();
    const r = await GET(token);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-robots-tag']).toMatch(/noindex/);
  });
});

describe('one-click (RFC 8058)', () => {
  it('writes a marketing opt-out with reason not_asked, source one_click, and no sign-in', async () => {
    const { cp, token } = await oneAddress();
    const r = await ONE_CLICK(token);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain('example.com');
    expect(await rows()).toMatchObject([{ channel: 'email', address_norm: 'jane.doe@example.com', contact_point_id: cp, scope: 'marketing', source: 'one_click', reason_code: 'not_asked' }]);
    expect((await GET(token)).body.data).toMatchObject({ state: 'unsubscribed', can_undo: true });
  });

  it('is idempotent: a second POST is 200 and still one row, one history entry', async () => {
    const { token } = await oneAddress();
    expect((await ONE_CLICK(token)).status).toBe(200);
    expect((await ONE_CLICK(token)).status).toBe(200);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(1);
    expect(await countRows(db.store(), 'mail_contact_events', `event = 'opt_out'`)).toBe(1);
  });

  it('keeps the send id the token named, as display context only', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    await ONE_CLICK(tokenFor(a.contact_point_id, SEND));
    expect((await rows())[0].send_id).toBe(SEND);
  });

  it('refuses anything but a form post with exactly List-Unsubscribe=One-Click, and writes nothing', async () => {
    const { token } = await oneAddress();
    const url = `/public/unsubscribe/${token}`;
    expect((await api().post(url).send({ 'List-Unsubscribe': 'One-Click' })).status).toBe(415); // JSON
    expect((await api().post(url).type('form').send('List-Unsubscribe=Yes')).status).toBe(400);
    expect((await api().post(url).type('form').send('')).status).toBe(400);
    expect((await api().post(url).type('form').send('List-Unsubscribe=One-Click&x=1')).status).toBe(400);
    expect((await api().post(url).type('text/plain').send('List-Unsubscribe=One-Click')).status).toBe(415);
    expect((await api().post(url).type('form').send(`List-Unsubscribe=One-Click&pad=${'a'.repeat(5000)}`)).status).toBe(413);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });

  it('a bad token gets 404 and writes nothing', async () => {
    expect((await ONE_CLICK('garbage')).status).toBe(404);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });
});

describe('opt-out from the page, with a reason', () => {
  it.each(['too_many', 'not_relevant', 'child_left', 'never_signed_up', 'prefer_not_to_say'])('stores reason %s with source link', async (reason_code) => {
    const { token } = await oneAddress();
    const r = await OPT_OUT(token, { reason_code });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ state: 'unsubscribed', can_undo: true });
    expect(await rows()).toMatchObject([{ scope: 'marketing', source: 'link', reason_code }]);
  });

  it('keeps the words for "other" and drops them for any other reason', async () => {
    const a = await oneAddress();
    await OPT_OUT(a.token, { reason_code: 'other', reason_text: '  moved away  ' });
    expect((await rows())[0]).toMatchObject({ reason_code: 'other', reason_text: 'moved away' });
    await db.store().query('DELETE FROM mail_suppressions');
    await OPT_OUT(a.token, { reason_code: 'too_many', reason_text: 'ignored' });
    expect((await rows())[0].reason_text).toBeNull();
  });

  it('needs a choice. not_asked, a made-up reason, unknown fields and non-JSON are refused', async () => {
    const { token } = await oneAddress();
    expect((await OPT_OUT(token, {})).status).toBe(400);
    expect((await OPT_OUT(token, { reason_code: 'not_asked' })).status).toBe(400);
    expect((await OPT_OUT(token, { reason_code: 'because' })).status).toBe(400);
    expect((await OPT_OUT(token, { reason_code: 'other', reason_text: 'x'.repeat(201) })).status).toBe(400);
    expect((await OPT_OUT(token, { reason_code: 'other', address: 'a@example.com' })).status).toBe(400);
    expect((await api().post(`/public/unsubscribe/${token}/opt-out`).type('form').send('reason_code=other')).status).toBe(415);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });

  it('a one-click opt-out gets the reason when the person then picks one, and stays one row', async () => {
    const { token } = await oneAddress();
    await ONE_CLICK(token);
    await OPT_OUT(token, { reason_code: 'too_many' });
    expect(await rows()).toMatchObject([{ source: 'one_click', reason_code: 'too_many' }]);
  });

  it('repeating the same opt-out is 200 and changes nothing more', async () => {
    const { token } = await oneAddress();
    await OPT_OUT(token, { reason_code: 'too_many' });
    expect((await OPT_OUT(token, { reason_code: 'not_relevant' })).status).toBe(200);
    expect(await rows()).toMatchObject([{ reason_code: 'too_many' }]);
  });

  it('a bad token is 404 and writes nothing', async () => {
    expect((await OPT_OUT('garbage', { reason_code: 'too_many' })).status).toBe(404);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });
});

describe('opt-out belongs to the address', () => {
  it('SHARED ADDRESS: one opt-out, both people see it, the other address of each person is untouched', async () => {
    const jane = await mkPerson(FAMILY.jane);
    const john = await mkPerson(FAMILY.john);
    const shared = (await mkAddress(jane.id, EMAILS.family)).data;
    await mkAddress(john.id, 'DOE.Family@example.com');
    await mkAddress(jane.id, EMAILS.jane);

    expect((await OPT_OUT(tokenFor(shared.contact_point_id), { reason_code: 'too_many' })).status).toBe(200);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(1);

    const janeList = (await api().get(`/people/${jane.id}/addresses`).set(manager())).body.data;
    const johnList = (await api().get(`/people/${john.id}/addresses`).set(manager())).body.data;
    expect(janeList.find((a: any) => a.address_norm === EMAILS.family)).toMatchObject({ state: 'opted_out', shared: true });
    expect(johnList[0]).toMatchObject({ address_norm: EMAILS.family, state: 'opted_out', shared: true });
    expect(janeList[0].suppressions).toHaveLength(1);
    // Jane's own address is still fine, and no person holds an opt-out of their own.
    expect(janeList.find((a: any) => a.address_norm === EMAILS.jane).state).toBe('unverified');
  });

  it('opting out one address leaves the same person other addresses alone', async () => {
    const f = await mkFamily();
    const second = (await mkAddress(f.jane.id, 'jane.work@example.org')).data;
    await OPT_OUT(tokenFor(second.contact_point_id), { reason_code: 'not_relevant' });
    const list = (await api().get(`/people/${f.jane.id}/addresses`).set(manager())).body.data;
    expect(list.map((a: any) => [a.address_norm, a.state]).sort()).toEqual([[EMAILS.jane, 'unverified'], ['jane.work@example.org', 'opted_out']]);
  });
});

describe('undo', () => {
  it('removes a link opt-out and a one-click opt-out, and logs it', async () => {
    const { token } = await oneAddress();
    await OPT_OUT(token, { reason_code: 'too_many' });
    const r = await UNDO(token);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ state: 'subscribed', undone: true });
    expect(await rows()).toHaveLength(0);
    expect(await countRows(db.store(), 'mail_contact_events', `event = 'opt_in'`)).toBe(1);
    expect(await countRows(db.store(), 'mail_contact_events', `event = 'opt_out'`)).toBe(1); // history stays

    await ONE_CLICK(token);
    expect((await UNDO(token)).body.data.undone).toBe(true);
    expect(await rows()).toHaveLength(0);
  });

  it('NEVER removes a bounce, a complaint or a staff row, whatever token is shown', async () => {
    const { cp, token } = await oneAddress();
    await insertRow(cp, EMAILS.jane, 'all', 'bounce');
    await insertRow(cp, EMAILS.jane, 'marketing', 'complaint'); // same scope as an opt-out
    const r = await UNDO(token);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ undone: false, state: 'unsubscribed', can_undo: false });
    expect((await rows()).map((x) => x.source).sort()).toEqual(['bounce', 'complaint']);

    await db.store().query('DELETE FROM mail_suppressions');
    await api().post('/suppressions').set(manager()).send({ address: EMAILS.jane, scope: 'marketing', reason_code: 'other' });
    expect((await UNDO(token)).body.data.undone).toBe(false);
    expect((await rows()).map((x) => x.source)).toEqual(['staff']);
  });

  it('a staff block placed over a link opt-out can no longer be undone by the recipient', async () => {
    const { token } = await oneAddress();
    await OPT_OUT(token, { reason_code: 'too_many' });
    await api().post('/suppressions').set(manager()).send({ address: EMAILS.jane, scope: 'marketing', reason_code: 'other' });
    expect((await UNDO(token)).body.data.undone).toBe(false);
    expect(await rows()).toMatchObject([{ source: 'staff' }]);
  });

  it('undo with nothing to undo is a harmless 200', async () => {
    const { token } = await oneAddress();
    expect((await UNDO(token)).body.data).toMatchObject({ state: 'subscribed', undone: false });
  });
});

describe('key rotation through the route', () => {
  it('a link made with the old key still works after the key changes, and new links use the new key', async () => {
    const { cp, token: old } = await oneAddress();
    process.env.MAIL_TOKEN_KEY = JSON.stringify(K2);
    process.env.MAIL_TOKEN_KEY_PREVIOUS = JSON.stringify(K1);
    expect((await GET(old)).status).toBe(200);
    const fresh = tokenFor(cp);
    expect(fresh.startsWith('k2.')).toBe(true);
    expect((await GET(fresh)).status).toBe(200);
    process.env.MAIL_TOKEN_KEY_PREVIOUS = JSON.stringify({ kid: 'none', key: '' });
    expect((await GET(old)).status).toBe(404);
  });
});

describe('MAIL_SEND_MODE', () => {
  it.each(['off', '', 'nonsense'])('mode "%s": every public route answers 503 and writes nothing', async (mode) => {
    const { token } = await oneAddress();
    process.env.MAIL_SEND_MODE = mode;
    expect((await GET(token)).status).toBe(503);
    expect((await ONE_CLICK(token)).status).toBe(503);
    expect((await OPT_OUT(token, { reason_code: 'too_many' })).status).toBe(503);
    expect((await UNDO(token)).status).toBe(503);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });

  it('is unset means off', async () => {
    const { token } = await oneAddress();
    delete process.env.MAIL_SEND_MODE;
    expect((await GET(token)).status).toBe(503);
  });

  it.each(['dryrun', 'allowlist', 'live'])('mode %s works', async (mode) => {
    const { token } = await oneAddress();
    process.env.MAIL_SEND_MODE = mode;
    expect((await GET(token)).status).toBe(200);
  });

  it('the browser preflight is answered even when the mode is off', async () => {
    process.env.MAIL_SEND_MODE = 'off';
    const r = await api().options('/public/unsubscribe/x/opt-out').set('Origin', ORIGIN).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type');
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
  });
});

describe('CORS preflight for the page', () => {
  it.each([
    ['GET', '/public/unsubscribe/sometoken'],
    ['POST', '/public/unsubscribe/sometoken/opt-out'],
    ['POST', '/public/unsubscribe/sometoken/undo'],
    ['POST', '/public/unsubscribe/sometoken'],
  ])('%s %s answers 204 with no sign-in', async (method, url) => {
    const r = await api().options(url).set('Origin', ORIGIN).set('Access-Control-Request-Method', method).set('Access-Control-Request-Headers', 'content-type');
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(r.headers['access-control-allow-headers']).toMatch(/content-type/i);
  });

  it('the real calls from the page need no Authorization header', async () => {
    const { token } = await oneAddress();
    const r = await api().get(`/public/unsubscribe/${token}`).set('Origin', ORIGIN);
    expect(r.status).toBe(200);
  });
});

describe('rate limit', () => {
  it('stops one caller after 20 writes a minute, with Retry-After, and lets them back in a minute later', async () => {
    // The per-token cap (10) is lower, so use bad tokens for the per-caller test.
    let n = 0;
    const bad = () => api().post(`/public/unsubscribe/garbage${n++}/undo`).send({}).set('X-Forwarded-For', '203.0.113.7');
    for (let i = 0; i < 20; i++) expect((await bad()).status).toBe(404);
    const blocked = await bad();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('60');
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect((await api().post('/public/unsubscribe/garbage/undo').send({}).set('X-Forwarded-For', '203.0.113.8')).status).toBe(404); // another caller is fine
    clock.advance(61_000);
    expect((await bad()).status).toBe(404);
  });

  it('stops hammering of one link from many callers: 10 writes a minute per token', async () => {
    const { token } = await oneAddress();
    const hit = (n: number) => UNDO(token).set('X-Forwarded-For', `198.51.100.${n}`);
    for (let i = 1; i <= 10; i++) expect((await hit(i)).status).toBe(200);
    expect((await hit(11)).status).toBe(429);
  });

  it('limits reads too: 60 a minute per caller', async () => {
    const { token } = await oneAddress();
    const hit = () => GET(token).set('X-Forwarded-For', '203.0.113.9');
    for (let i = 0; i < 60; i++) expect((await hit()).status).toBe(200);
    expect((await hit()).status).toBe(429);
  });

  it('uses the last x-forwarded-for entry, so a caller cannot dodge the limit by typing a new first one', async () => {
    for (let i = 0; i < 20; i++) expect((await api().post(`/public/unsubscribe/g${i}/undo`).send({}).set('X-Forwarded-For', `10.0.0.${i}, 203.0.113.50`)).status).toBe(404);
    const r = await api().post('/public/unsubscribe/gx/undo').send({}).set('X-Forwarded-For', '10.9.9.9, 203.0.113.50');
    expect(r.status).toBe(429);
  });
});
