// PATCH /sends/:id: edit a draft. A test send is only valid for the sender, content and audience it was sent with.
// SES is a FakeSes; nothing here reaches the real service.
import { api } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { TODAY } from '../helpers/audience-world';
import { joeyOnTeam, useSendWorld } from '../helpers/sends-world';

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');

const patch = (id: string, body: unknown) => api().patch(`/sends/${id}`).set(manager()).send(body as object);
const row = async (id: string) => (await w.rows(`SELECT name, purpose, sender_id, content_version_id, subject, preheader, email_template_version_id, audience, test_sent_at, status FROM mail_sends WHERE id = $1`, [id]))[0];

let teamId: string | undefined;
async function tested(type: 'marketing' | 'guaranteed' = 'marketing') {
  const team = (teamId ??= (await joeyOnTeam()).team);
  const send = await w.mkSend({ team, type });
  expect((await w.test(send.id)).body.data.test_recorded).toBe(true);
  return { send, team };
}

describe('PATCH /sends/:id', () => {
  beforeEach(() => { teamId = undefined; });

  it('a new name keeps the test; the answer has data and problems; the log says what changed', async () => {
    const { send } = await tested();
    const r = await patch(send.id, { name: 'Spring camp' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: send.id, name: 'Spring camp', status: 'draft' });
    expect(r.body.data.test_sent_at).not.toBeNull();
    expect(Array.isArray(r.body.problems)).toBe(true);
    const log = await w.rows(`SELECT detail FROM mail_send_log WHERE send_id = $1 AND event = 'edited'`, [send.id]);
    expect(log).toMatchObject([{ detail: { changed: ['name'], test_cleared: false } }]);
  });

  it('the same sender, content and audience sent again keep the test', async () => {
    const { send } = await tested();
    const r = await patch(send.id, { sender_id: send.sender_id, content_version_id: send.content_version_id, audience: send.audience });
    expect(r.status).toBe(200);
    expect((await row(send.id)).test_sent_at).not.toBeNull();
  });

  it('a different sender clears the test, and start is then refused until a new test', async () => {
    const { send } = await tested();
    const other = await w.mkSender('guaranteed'); // the wrong kind for marketing mail: allowed on a draft, reported in problems
    const r = await patch(send.id, { sender_id: other.id });
    expect(r.status).toBe(200);
    expect(r.body.problems.map((p: any) => p.code)).toContain('SENDER_TYPE_MISMATCH');
    expect(r.body.data.test_sent_at).toBeNull();
    const s = await w.start(send.id, 2);
    expect(s.status).toBeGreaterThanOrEqual(400);
    expect(s.body.code).toBe('TEST_SEND_REQUIRED');
  });

  it('new content clears the test and recopies subject, preheader and layout version', async () => {
    const { send } = await tested();
    const cv = await w.mkContent('marketing', 'A new subject');
    const r = await patch(send.id, { content_version_id: cv.id });
    expect(r.status).toBe(200);
    const after = await row(send.id);
    expect(after.content_version_id).toBe(cv.id);
    expect(after.subject).toBe('A new subject');
    expect(after.preheader).toMatch(/Sign up before/);
    expect(after.email_template_version_id).not.toBe(send.email_template_version_id);
    expect(after.test_sent_at).toBeNull();
  });

  it('a new audience clears the test', async () => {
    const { send, team } = await tested();
    const r = await patch(send.id, { audience: { rule: { team_id: team }, deliver_to: 'both' } });
    expect(r.status).toBe(200);
    expect(r.body.data.audience.deliver_to).toBe('both');
    expect((await row(send.id)).test_sent_at).toBeNull();
  });

  it('refuses content of the other kind, unknown ids, empty and unknown keys', async () => {
    const { send } = await tested();
    const g = await w.mkContent('guaranteed');
    expect((await patch(send.id, { content_version_id: g.id })).body.code).toBe('TYPE_MISMATCH');
    const nope = '99999999-9999-4999-8999-999999999999';
    expect((await patch(send.id, { sender_id: nope })).body.code).toBe('UNKNOWN_SENDER');
    expect((await patch(send.id, { content_version_id: nope })).body.code).toBe('UNKNOWN_CONTENT_VERSION');
    expect((await patch(send.id, { audience: { segment_id: nope } })).body.code).toBe('UNKNOWN_SEGMENT');
    expect((await patch(send.id, {})).status).toBe(400);
    expect((await patch(send.id, { type: 'guaranteed' })).status).toBe(400);
    expect((await patch(send.id, { channels: ['email'] })).status).toBe(400);
    expect((await patch(nope, { name: 'x' })).status).toBe(404);
    expect((await patch('not-an-id', { name: 'x' })).status).toBe(400);
    expect((await row(send.id)).subject).toBe('Fall registration is open');
  });

  it('purpose: guaranteed needs 5+ characters, marketing must stay empty, and a changed purpose keeps the test', async () => {
    const m = await tested('marketing');
    expect((await patch(m.send.id, { purpose: 'because' })).status).toBe(400);
    const g = await tested('guaranteed');
    expect((await patch(g.send.id, { purpose: 'abc' })).body.code).toBe('PURPOSE_REQUIRED');
    expect((await patch(g.send.id, { purpose: '' })).body.code).toBe('PURPOSE_REQUIRED');
    const r = await patch(g.send.id, { purpose: 'The field changed again' });
    expect(r.status).toBe(200);
    expect(r.body.data.purpose).toBe('The field changed again');
    expect(r.body.data.test_sent_at).not.toBeNull();
  });

  it('a scheduled, canceled or frozen send is 409 BAD_STATE and stays as it was', async () => {
    const { send } = await tested();
    const when = await api().post(`/sends/${send.id}/schedule`).set(manager()).send({ scheduled_at: '2026-12-20T09:30', expected_count: (await w.review(send.id)).counts.addresses_to_mail });
    expect(when.status).toBe(200);
    const r = await patch(send.id, { name: 'Late change' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('BAD_STATE');
    expect((await row(send.id)).name).toBe('Test send');

    const { send: s2 } = await tested();
    await w.go(s2.id); // frozen and queued
    expect((await patch(s2.id, { name: 'x' })).body.code).toBe('BAD_STATE');
    await w.drain();
    expect((await patch(s2.id, { name: 'x' })).status).toBe(409); // sent

    const { send: s3 } = await tested();
    await api().post(`/sends/${s3.id}/cancel`).set(manager()).send({});
    expect((await patch(s3.id, { name: 'x' })).status).toBe(409);
  });

  it('a paused or sending send is 409 BAD_STATE too', async () => {
    for (const status of ['paused', 'sending']) {
      const { send } = await tested();
      await w.rows(`UPDATE mail_sends SET status = $2 WHERE id = $1 RETURNING id`, [send.id, status]);
      const r = await patch(send.id, { name: 'x' });
      expect(`${status} ${r.status} ${r.body.code}`).toBe(`${status} 409 BAD_STATE`);
      expect((await row(send.id)).name).toBe('Test send');
    }
  });

  it('needs a signed-in staff member', async () => {
    const { send } = await tested();
    expect((await api().patch(`/sends/${send.id}`).send({ name: 'x' })).status).toBe(401);
  });
});
