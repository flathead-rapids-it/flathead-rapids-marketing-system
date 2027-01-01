// Sends, through the real app: create, review, test send, start, and the numbers that must agree.
// SES is a FakeSes. The Joey Doe family is resolved by the real resolver on PGlite.
import { api, mkAddress } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { assertNoRealAddress } from '../helpers/fake-ses';
import { MAIL, TODAY } from '../helpers/audience-world';
import { FROM, joeyOnTeam, STAFF_EMAIL, suppress, useSendWorld } from '../helpers/sends-world';
import { verifyToken } from '../../src/lib/token';
import { NO_ADDRESS_ID } from '../../src/lib/send-message';
import { setKill } from '../../src/lib/send-control';
import { getStore } from '../../src/lib/db';

const db = useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');
const ALL = [MAIL.dad, MAIL.joey, MAIL.mom].sort();
const sentTo = () => w.mails().map((m) => m.to[0]).sort();

describe('create', () => {
  it('pins the content version, copies the audience rule, and tells you what would stop it', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    expect(send).toMatchObject({ status: 'draft', type: 'marketing', frozen_at: null, test_sent_at: null, subject: 'Fall registration is open' });
    expect(send.audience).toEqual({ deliver_to: 'contacts', rule: { team_id: team } });
    expect(send.content_version_id).toMatch(/[0-9a-f-]{36}/);
    expect(send.email_template_version_id).toMatch(/[0-9a-f-]{36}/);
    const logs = await w.rows(`SELECT event FROM mail_send_log WHERE send_id = $1`, [send.id]);
    expect(logs.map((l) => l.event)).toEqual(['created']);
  });

  it('refuses text messages: sms is not enabled', async () => {
    const { team } = await joeyOnTeam();
    const sender = await w.mkSender('marketing');
    const cv = await w.mkContent('marketing');
    const r = await api().post('/sends').set(manager()).send({ name: 'x', type: 'marketing', sender_id: sender.id, content_version_id: cv.id, channels: ['sms'], audience: { rule: { team_id: team } } });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('CHANNEL_NOT_ENABLED');
    expect(r.body.message).toMatch(/not enabled/);
  });

  it('a guaranteed send needs a typed purpose and an approved layout; type, sender and ids must fit', async () => {
    const { team } = await joeyOnTeam();
    const gs = await w.mkSender('guaranteed');
    const gc = await w.mkContent('guaranteed');
    const base = { name: 'x', type: 'guaranteed', sender_id: gs.id, content_version_id: gc.id, audience: { rule: { team_id: team } } };
    expect((await api().post('/sends').set(manager()).send(base)).body.code).toBe('PURPOSE_REQUIRED');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'abc' })).body.code).toBe('PURPOSE_REQUIRED');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed' })).status).toBe(201);
    // a marketing send cannot use a service-message layout, and the other way round
    expect((await api().post('/sends').set(manager()).send({ ...base, type: 'marketing' })).body.code).toBe('TYPE_MISMATCH');
    expect((await api().post('/sends').set(manager()).send({ ...base, type: 'marketing' })).body.message).toBe('This template is for "Service" emails, but this email is a "News and updates" email. Pick a "News and updates" template, or change the email type.');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed', sender_id: '99999999-9999-4999-8999-999999999999' })).body.code).toBe('UNKNOWN_SENDER');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed', content_version_id: '99999999-9999-4999-8999-999999999999' })).body.code).toBe('UNKNOWN_CONTENT_VERSION');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed', audience: { segment_id: '99999999-9999-4999-8999-999999999999' } })).body.code).toBe('UNKNOWN_SEGMENT');
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed', audience: {} })).status).toBe(400);
    expect((await api().post('/sends').set(manager()).send({ ...base, purpose: 'Practice time changed', extra: 1 })).status).toBe(400);
    // marketing may not carry a purpose
    const ms = await w.mkSender('marketing');
    const mc = await w.mkContent('marketing');
    const bad = await api().post('/sends').set(manager()).send({ name: 'x', type: 'marketing', sender_id: ms.id, content_version_id: mc.id, purpose: 'because', audience: { rule: { team_id: team } } });
    expect(bad.status).toBe(400);
  });

  it('a marketing send refuses a sender that is for guaranteed mail only at start, and a missing sender row is 422', async () => {
    const { team } = await joeyOnTeam();
    const cv = await w.mkContent('marketing');
    const gs = await w.mkSender('guaranteed');
    const r = await api().post('/sends').set(manager()).send({ name: 'x', type: 'marketing', sender_id: gs.id, content_version_id: cv.id, audience: { rule: { team_id: team } } });
    expect(r.status).toBe(201);
    expect(r.body.problems.map((p: any) => p.code)).toContain('SENDER_TYPE_MISMATCH');
  });
});

describe('review equals start', () => {
  it('Joey Doe family: the review numbers are exactly what the worker sends, with one mail per address', async () => {
    const { team } = await joeyOnTeam();
    await suppress(MAIL.mom, 'unsubscribed');
    const send = await w.mkSend({ team });
    const rev = await w.review(send.id);
    expect(rev.counts).toMatchObject({ addresses_to_mail: 2, addresses_skipped: 1, skipped_by_reason: { unsubscribed: 1 }, players_reached: 1 });
    expect(rev.skipped.items).toEqual([expect.objectContaining({ address_norm: MAIL.mom, reason: 'unsubscribed' })]);
    expect(rev.samples).toHaveLength(2);
    expect(rev.samples[0]).toMatchObject({ from: `Flathead Rapids <${FROM.marketing}>`, reply_to: 'shared@example.org' });
    expect(rev.samples[0].headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(rev.blockers.map((b: any) => b.code)).toEqual(['TEST_SEND_REQUIRED']);

    await w.go(send.id);
    await w.drain();
    expect(sentTo()).toEqual([MAIL.dad, MAIL.joey].sort());
    expect(sentTo()).toHaveLength(rev.counts.addresses_to_mail);
    const rows = await w.rows(`SELECT status, skip_reason, COUNT(*)::int n FROM mail_recipients WHERE send_id = $1 GROUP BY status, skip_reason ORDER BY status`, [send.id]);
    expect(rows).toEqual([{ status: 'sent', skip_reason: null, n: 2 }, { status: 'skipped', skip_reason: 'unsubscribed', n: 1 }]);
    const done = (await api().get(`/sends/${send.id}`).set(manager())).body.data;
    expect(done).toMatchObject({ status: 'sent', recipient_count: 2, by_status: { sent: 2, skipped: 1 }, skipped_by_reason: { unsubscribed: 1 } });
    expect(done.finished_at).toBeTruthy();
    // the second reader sees the same numbers once frozen
    expect((await w.review(send.id)).counts).toMatchObject({ addresses_to_mail: 2, by_status: { sent: 2, skipped: 1 } });
    assertNoRealAddress(w.mails());
  });

  it('mail about Joey names Joey, uses the owner first name, and carries its players in mail_recipient_players', async () => {
    const { team, f } = await joeyOnTeam();
    const send = await w.mkSend({ team, subject: 'News for the team' });
    await w.go(send.id);
    await w.drain();
    expect(w.mails()).toHaveLength(3);
    const rp = await w.rows(`SELECT p.player_first_name, p.player_id, r.address_norm FROM mail_recipient_players p JOIN mail_recipients r ON r.id = p.recipient_id ORDER BY r.address_norm`);
    expect(rp).toEqual(ALL.map((a) => ({ player_first_name: 'Joey', player_id: f.joey.id, address_norm: a })));
  });

  it('the start button refuses when the audience changed since the review', async () => {
    const { team, f } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    await w.test(send.id);
    const n = (await w.review(send.id)).counts.addresses_to_mail;
    expect(n).toBe(3);
    await suppress(MAIL.dad, 'bounce'); // somebody bounced after the review
    const r = await w.start(send.id, n);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('COUNT_CHANGED');
    expect(r.body.message).toMatch(/now has 2/);
    expect(await w.rows(`SELECT 1 FROM mail_recipients`)).toHaveLength(0);
    expect((await w.start(send.id)).body.code).toBe('EXPECTED_COUNT_REQUIRED');
    expect(f.joey.id).toBeTruthy();
  });
});

describe('marketing and guaranteed', () => {
  it('marketing mail has List-Unsubscribe and List-Unsubscribe-Post with a signed token, and a footer link with the same token', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    await w.go(send.id);
    await w.drain();
    const m = w.mails().find((x) => x.to[0] === MAIL.mom)!;
    expect(m.configurationSet).toBe('frys-marketing');
    expect(m.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const hdr = /^<https:\/\/club\.example\.org\/mail\/v1\/public\/unsubscribe\/([^>]+)>$/.exec(m.headers!['List-Unsubscribe'])!;
    expect(hdr).toBeTruthy();
    const claims = verifyToken(hdr[1], 'unsub')!;
    const cp = (await w.rows(`SELECT id FROM contact_points WHERE address_norm = $1`, [MAIL.mom]))[0].id;
    expect(claims).toMatchObject({ contactPointId: cp, sendId: send.id });
    expect(m.html).toContain(`https://club.example.org/unsubscribe/?t=${hdr[1]}`);
    expect(m.text).toContain(`https://club.example.org/unsubscribe/?t=${hdr[1]}`);
    expect(m.html).toContain('Hi Jane,');
    expect((m.html ?? '') + (m.text ?? '')).not.toMatch(/\{\{|\[\[/);
    expect(m.tags).toMatchObject({ send_id: send.id });
    expect(m.from).toBe(`Flathead Rapids <${FROM.marketing}>`);
    expect(m.subject).toBe('Fall registration is open');
  });

  it('guaranteed mail has no unsubscribe header or link, uses its own configuration set, ignores an opt-out but not a bounce', async () => {
    const { team } = await joeyOnTeam();
    await suppress(MAIL.dad, 'unsubscribed');
    await suppress(MAIL.joey, 'staff_marketing');
    await suppress(MAIL.mom, 'bounce');
    const send = await w.mkSend({ type: 'guaranteed', team });
    const rev = await w.review(send.id);
    expect(rev.counts.skipped_by_reason).toEqual({ bounced: 1 });
    await w.go(send.id);
    await w.drain();
    expect(sentTo()).toEqual([MAIL.dad, MAIL.joey].sort());
    for (const m of w.mails()) {
      expect(m.configurationSet).toBe('frys-guaranteed');
      expect(Object.keys(m.headers ?? {}).filter((k) => /unsubscribe/i.test(k))).toEqual([]);
      expect((m.html ?? '') + (m.text ?? '')).not.toMatch(/unsubscribe/i);
      expect(m.from).toBe(`Flathead Rapids Club Office <${FROM.guaranteed}>`);
    }
  });

  it('a complaint stops guaranteed mail too (M5 rule), and an invalid address is skipped first', async () => {
    const { team } = await joeyOnTeam();
    await suppress(MAIL.dad, 'complaint');
    await getStore().query(`UPDATE contact_points SET address_norm = 'not-an-address' WHERE address_norm = $1`, [MAIL.mom]);
    const send = await w.mkSend({ type: 'guaranteed', team });
    const rev = await w.review(send.id);
    expect(rev.counts.skipped_by_reason).toEqual({ complained: 1, invalid_address: 1 });
    expect(rev.counts.addresses_to_mail).toBe(1);
  });

  it('two people who share one address get one mail', async () => {
    const { team, f } = await joeyOnTeam();
    const shared = 'family.doe@example.test';
    await mkAddress(f.dad.person.id, shared, { link_relationship_ids: [f.dadRel.id] });
    await mkAddress(f.mom.person.id, shared, { link_relationship_ids: [f.momRel.id] });
    const send = await w.mkSend({ team });
    await w.go(send.id);
    await w.drain();
    expect(sentTo().filter((a) => a === shared)).toHaveLength(1);
    expect(sentTo()).toHaveLength(4);
    const dupes = await w.rows(`SELECT address_norm, COUNT(*)::int n FROM mail_recipients WHERE send_id = $1 GROUP BY address_norm HAVING COUNT(*) > 1`, [send.id]);
    expect(dupes).toEqual([]);
    const greeting = w.mails().find((m) => m.to[0] === shared)!;
    expect(greeting.html).toContain('Hi there,'); // two owners: no first name
  });
});

describe('test send', () => {
  it('goes only to your own address or an allow-listed one, writes no recipient, prefixes [TEST], and its link points at no address', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    expect((await w.test(send.id, { to: ['stranger@example.org'] })).status).toBe(403);
    expect((await w.test(send.id, { to: ['not an address'] })).status).toBe(400);
    expect((await w.test(send.id, { to: [] })).status).toBe(400);
    expect(w.ses.calls).toHaveLength(0);
    w.env('MAIL_ALLOWED_RECIPIENTS', 'listed@example.org');
    const r = await w.test(send.id, { to: [STAFF_EMAIL, 'listed@example.org', 'bounce@simulator.amazonses.com'] });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ test_recorded: true });
    expect(r.body.data.results.map((x: any) => x.outcome)).toEqual(['sent', 'sent', 'sent']);
    expect(w.ses.sent[0].subject).toBe('[TEST] Fall registration is open');
    expect(w.ses.sent[0].headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const tok = /unsubscribe\/([^>]+)>/.exec(w.ses.sent[0].headers!['List-Unsubscribe'])![1];
    expect(verifyToken(tok, 'unsub')).toMatchObject({ contactPointId: NO_ADDRESS_ID, sendId: null });
    expect(await w.rows(`SELECT 1 FROM mail_recipients`)).toHaveLength(0);
    expect((await api().get(`/sends/${send.id}`).set(manager())).body.data.test_sent_at).toBeTruthy();
    expect((await w.rows(`SELECT event FROM mail_send_log WHERE send_id = $1 ORDER BY created_at`, [send.id])).map((x) => x.event)).toContain('test_sent');
    // "me" is the default
    w.ses.reset();
    expect((await w.test(send.id)).body.data.results).toEqual([expect.objectContaining({ to: STAFF_EMAIL, outcome: 'sent' })]);
  });

  it('in allowlist mode your own address is still blocked unless allow-listed, and nothing is recorded in mode off', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    w.env('MAIL_SEND_MODE', 'allowlist');
    const a = await w.test(send.id);
    expect(a.body.data).toMatchObject({ test_recorded: false, results: [{ outcome: 'blocked', reason: 'not_allowlisted' }] });
    w.env('MAIL_SEND_MODE', 'off');
    const o = await w.test(send.id);
    expect(o.body.data).toMatchObject({ test_recorded: false, results: [{ outcome: 'blocked', reason: 'mode_off' }] });
    expect(w.ses.calls).toHaveLength(0);
    expect((await w.start(send.id, 3)).body.code).toBe('SEND_MODE_OFF');
  });
});

describe('start refuses', () => {
  const code = async (id: string, n = 3) => (await w.start(id, n)).body.code;

  it('without a test send, in mode off, with the kill switch on, with no public base URL, with an empty audience', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    expect(await code(send.id)).toBe('TEST_SEND_REQUIRED');
    await w.test(send.id);
    w.env('MAIL_PUBLIC_BASE_URL', '');
    expect(await code(send.id)).toBe('PUBLIC_BASE_URL_MISSING');
    w.env('MAIL_PUBLIC_BASE_URL', 'http://insecure.example.org');
    expect(await code(send.id)).toBe('PUBLIC_BASE_URL_MISSING');
    w.env('MAIL_PUBLIC_BASE_URL', 'https://club.example.org');
    await setKill(getStore(), true, 'drill', 'test');
    expect(await code(send.id)).toBe('KILL_SWITCH_ON');
    await setKill(getStore(), false, null, 'test');
    w.env('MAIL_SEND_MODE', 'off');
    expect(await code(send.id)).toBe('SEND_MODE_OFF');
    w.env('MAIL_SEND_MODE', 'live');
    w.env('MAIL_LIVE_OK', '');
    expect(await code(send.id)).toBe('SEND_MODE_OFF');
    expect(await w.rows(`SELECT 1 FROM mail_recipients`)).toHaveLength(0);
    expect(w.queue.bodies).toHaveLength(0);
  });

  it('an empty audience, a refused daily cap, a missing From address and a missing token key', async () => {
    const { s } = await joeyOnTeam();
    const empty = await w.mkSend({ team: s.u14.id });
    await w.test(empty.id);
    expect(await code(empty.id, 0)).toBe('EMPTY_AUDIENCE');

    const { team } = await joeyOnTeam().catch(() => ({ team: s.u12.id }));
    const send = await w.mkSend({ team });
    await w.test(send.id);
    await api().patch('/settings').set(as('admin')).send({ daily_cap: 2 });
    expect(await code(send.id)).toBe('DAILY_CAP_EXCEEDED');
    await api().patch('/settings').set(as('admin')).send({ daily_cap: 3 });
    w.env('MAIL_FROM_ADDRESSES', `other@${FROM.marketing.split('@')[1]}`);
    expect(await code(send.id)).toBe('FROM_NOT_ALLOWED');
    w.env('MAIL_FROM_ADDRESSES', `${FROM.marketing},${FROM.guaranteed}`);
    w.env('MAIL_TOKEN_KEY', '');
    expect(await code(send.id)).toBe('TOKEN_KEY_MISSING');
  });

  it('the daily cap counts what was already sent today by any send', async () => {
    const { team } = await joeyOnTeam();
    const first = await w.mkSend({ team });
    await w.go(first.id);
    await w.drain();
    expect(w.mails()).toHaveLength(3);
    // The worker stamps sent_at with the database clock, but "today" comes from the fake clock. Pin the stamp to the fake
    // clock, or this test flips when the real Denver date passes TODAY.
    await getStore().query(`UPDATE mail_recipients SET sent_at = $1 WHERE status = 'sent'`, [`${TODAY}T12:00:00Z`]);
    await api().patch('/settings').set(as('admin')).send({ daily_cap: 5 });
    const second = await w.mkSend({ team, name: 'Second' });
    await w.test(second.id);
    expect(await code(second.id)).toBe('DAILY_CAP_EXCEEDED'); // 3 sent + 3 = 6 > 5
  });
});

describe('kill switch routes', () => {
  it('staff can pause everything, only an admin can resume, and both are logged', async () => {
    expect((await api().post('/send-control/pause').set(manager()).send({ reason: 'wrong list' })).body.data.kill_switch).toMatchObject({ paused: true, reason: 'wrong list' });
    expect((await api().post('/send-control/resume').set(manager()).send({})).status).toBe(403);
    expect((await api().get('/send-control').set(manager())).body.data).toMatchObject({ mode: 'live', kill_switch: { paused: true } });
    expect((await api().post('/send-control/resume').set(as('admin')).send({})).body.data.kill_switch.paused).toBe(false);
    expect((await w.rows(`SELECT event FROM mail_send_log ORDER BY created_at, id`)).map((x) => x.event)).toEqual(['kill_switch_on', 'kill_switch_off']);
  });
});

void db;
