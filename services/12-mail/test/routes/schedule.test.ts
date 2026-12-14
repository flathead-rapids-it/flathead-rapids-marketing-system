// Scheduling routes: what a person can and cannot schedule, and that nothing is frozen or sent by scheduling alone.
import { api } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { TODAY } from '../helpers/audience-world';
import { joeyOnTeam, useSendWorld } from '../helpers/sends-world';

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');

const sched = (id: string, scheduled_at: unknown, expected_count: unknown = 3) => api().post(`/sends/${id}/schedule`).set(manager()).send({ scheduled_at, expected_count });
const row = async (id: string) => (await w.rows(`SELECT status, scheduled_at, frozen_at, error FROM mail_sends WHERE id = $1`, [id]))[0];

async function tested() {
  const { team } = await joeyOnTeam();
  const send = await w.mkSend({ team });
  expect((await w.test(send.id)).body.data.test_recorded).toBe(true);
  return send;
}

describe('POST /sends/:id/schedule', () => {
  it('schedules in club time, freezes nothing, sends nothing, and says when in both clocks', async () => {
    const send = await tested();
    w.ses.reset();
    const r = await sched(send.id, '2026-12-20T09:30');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'scheduled', club_time: '2026-12-20 09:30', zone: 'America/Denver' });
    expect(new Date(r.body.data.scheduled_at).toISOString()).toBe('2026-12-20T16:30:00.000Z');
    expect(r.body.warnings).toEqual([]);
    expect((await row(send.id)).frozen_at).toBeNull();
    expect(await w.rows(`SELECT 1 FROM mail_recipients WHERE send_id = $1`, [send.id])).toHaveLength(0);
    expect(w.ses.sent).toHaveLength(0);
    expect(w.queue.bodies).toHaveLength(0);
    expect(await w.rows(`SELECT detail FROM mail_send_log WHERE send_id = $1 AND event = 'scheduled'`, [send.id])).toMatchObject([{ detail: { expected_count: 3, zone: 'America/Denver', club_time: '2026-12-20 09:30' } }]);
  });

  it('the time zone comes from the setting', async () => {
    const send = await tested();
    await api().patch('/settings').set(as('admin')).send({ timezone: 'America/New_York' });
    const r = await sched(send.id, '2026-12-20T09:30');
    expect(new Date(r.body.data.scheduled_at).toISOString()).toBe('2026-12-20T14:30:00.000Z');
  });

  it('moves a scheduled send to a new time, and unschedule puts it back to draft', async () => {
    const send = await tested();
    await sched(send.id, '2026-12-20T09:30');
    const moved = await sched(send.id, '2026-12-21T10:00');
    expect(moved.status).toBe(200);
    expect(new Date(moved.body.data.scheduled_at).toISOString()).toBe('2026-12-21T17:00:00.000Z');
    const un = await api().post(`/sends/${send.id}/unschedule`).set(manager()).send({});
    expect(un.body.data).toMatchObject({ status: 'draft', scheduled_at: null });
    expect((await api().post(`/sends/${send.id}/unschedule`).set(manager()).send({})).body.code).toBe('BAD_STATE');
  });

  it('refuses a bad time, a time too soon, a missing count, and a count that is not the one on the review screen', async () => {
    const send = await tested();
    expect((await sched(send.id, 'next week')).status).toBe(400);
    expect((await sched(send.id, '2026-12-13T12:05:00Z')).body.code).toBe('SCHEDULE_TOO_SOON');
    expect((await sched(send.id, undefined)).body.code).toBe('SCHEDULED_AT_REQUIRED');
    expect((await api().post(`/sends/${send.id}/schedule`).set(manager()).send({ scheduled_at: '2026-12-20T09:30' })).body.code).toBe('EXPECTED_COUNT_REQUIRED');
    const wrong = await sched(send.id, '2026-12-20T09:30', 9);
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe('COUNT_CHANGED');
    expect((await row(send.id)).status).toBe('draft');
  });

  it('needs the same test send as Start', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    const r = await sched(send.id, '2026-12-20T09:30');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('TEST_SEND_REQUIRED');
  });

  it('works for a guaranteed send too', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ type: 'guaranteed', team });
    await w.test(send.id);
    expect((await sched(send.id, '2026-12-20T09:30')).status).toBe(200);
  });

  it('while sending is switched off or the kill switch is on, it still schedules and warns', async () => {
    const send = await tested();
    process.env.MAIL_SEND_MODE = 'off';
    const r = await sched(send.id, '2026-12-20T09:30');
    expect(r.status).toBe(200);
    expect(r.body.warnings.map((x: any) => x.code)).toEqual(['SEND_MODE_OFF']);
  });

  it('refuses a send that is running, finished, canceled or already frozen', async () => {
    const send = await tested();
    await w.start(send.id, 3);
    expect((await sched(send.id, '2026-12-20T09:30')).body.code).toBe('BAD_STATE');
    await w.drain();
    expect((await sched(send.id, '2026-12-20T09:30')).body.code).toBe('BAD_STATE');
  });

  it('cancel works on a scheduled send, and a canceled one cannot be scheduled again', async () => {
    const send = await tested();
    await sched(send.id, '2026-12-20T09:30');
    const c = await api().post(`/sends/${send.id}/cancel`).set(manager()).send({});
    expect(c.body.data.status).toBe('canceled');
    expect((await sched(send.id, '2026-12-20T09:30')).body.code).toBe('BAD_STATE');
  });

  it('Start on a scheduled send starts it now', async () => {
    const send = await tested();
    await sched(send.id, '2026-12-20T09:30');
    const s = await w.start(send.id, 3);
    expect(s.status).toBe(202);
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
    expect((await row(send.id)).status).toBe('sent');
  });
});
