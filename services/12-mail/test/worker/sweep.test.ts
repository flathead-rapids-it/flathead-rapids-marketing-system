// The sweeper: scheduled starts (U17), stuck rows (U12), lost queue messages, and the promise that it never touches SES.
import fs from 'node:fs';
import path from 'node:path';
import { api, mkPerson } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { MAIL, onTeam, ownAddress, TODAY } from '../helpers/audience-world';
import { joeyOnTeam, suppress, useSendWorld } from '../helpers/sends-world';
import { sweep, STUCK_MINUTES, LOST_HOURS } from '../../src/lib/sweep';
import { setKill } from '../../src/lib/send-control';
import { getStore } from '../../src/lib/db';
import { handler } from '../../src/sweeper-lambda';

useTestDb();
const clock = useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');
const MIN = 60_000;

const sweepNow = (o: Parameters<typeof sweep>[1] = {}) => sweep(getStore(), { queue: w.queue, ...o });
const sendRow = async (id: string) => (await w.rows(`SELECT status, scheduled_at, error, recipient_count, frozen_at FROM mail_sends WHERE id = $1`, [id]))[0];

/** A tested send scheduled for `inMin` minutes from the fake now, for the Joey family (3 addresses). */
async function scheduled(inMin = 30, type: 'marketing' | 'guaranteed' = 'marketing') {
  const { team, s } = await joeyOnTeam();
  const send = await w.mkSend({ type, team });
  await w.test(send.id);
  const at = new Date(clock.now().getTime() + inMin * MIN).toISOString();
  const r = await api().post(`/sends/${send.id}/schedule`).set(manager()).send({ scheduled_at: at, expected_count: 3 });
  if (r.status !== 200) throw new Error(`schedule ${r.status} ${JSON.stringify(r.body)}`);
  w.ses.reset();
  return { send, team, season: s };
}

describe('scheduled sends', () => {
  it('start when their time comes, not before: the audience is frozen then, and the worker sends it', async () => {
    const { send } = await scheduled(30);
    clock.advance(29 * MIN);
    expect((await sweepNow()).started).toEqual([]);
    expect((await sendRow(send.id)).status).toBe('scheduled');
    expect(w.queue.bodies).toHaveLength(0);
    clock.advance(2 * MIN);
    const r = await sweepNow();
    expect(r.started).toEqual([send.id]);
    expect((await sendRow(send.id)).status).toBe('sending');
    expect(w.queue.bodies).toHaveLength(3);
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
    expect((await sendRow(send.id)).status).toBe('sent');
    expect(w.mails()).toHaveLength(3);
  });

  it('a second sweep, or two sweeps at once, start it once (U17)', async () => {
    const { send } = await scheduled(10);
    clock.advance(11 * MIN);
    const [a, b] = await Promise.all([sweepNow(), sweepNow()]);
    expect([...a.started, ...b.started].length).toBeGreaterThanOrEqual(1);
    await sweepNow();
    // however the two runs interleaved, every recipient is queued, and the worker mails each address once
    expect(await w.rows(`SELECT COUNT(*)::int n FROM mail_recipients WHERE send_id = $1`, [send.id])).toEqual([{ n: 3 }]);
    await w.drain();
    expect(w.mails().map((m) => m.to[0]).sort()).toEqual([MAIL.dad, MAIL.joey, MAIL.mom].sort());
  });

  it('read the audience again at start: somebody who opted out after scheduling is skipped', async () => {
    const { send } = await scheduled(10);
    await suppress(MAIL.dad, 'unsubscribed');
    clock.advance(11 * MIN);
    await sweepNow();
    await w.drain();
    expect(w.mails().map((m) => m.to[0]).sort()).toEqual([MAIL.joey, MAIL.mom].sort());
    expect((await sendRow(send.id)).recipient_count).toBe(2);
    expect(await w.rows(`SELECT skip_reason FROM mail_recipients WHERE send_id = $1 AND status = 'skipped'`, [send.id])).toEqual([{ skip_reason: 'unsubscribed' }]);
  });

  it('a bounce that arrived after scheduling is skipped too, for guaranteed mail as well', async () => {
    const { send } = await scheduled(10, 'guaranteed');
    await suppress(MAIL.mom, 'bounce');
    clock.advance(11 * MIN);
    await sweepNow();
    await w.drain();
    expect(w.mails().map((m) => m.to[0]).sort()).toEqual([MAIL.dad, MAIL.joey].sort());
    expect((await sendRow(send.id)).status).toBe('sent');
  });

  it('go back to draft when the audience grew past what the person confirmed (3 + 5 allowed)', async () => {
    const { send, season } = await scheduled(10);
    for (let i = 0; i < 6; i++) {
      const p = await mkPerson({ first_name: 'Riley', last_name: 'Roe', is_player: true });
      await ownAddress(p.id, `riley${i}.roe@example.test`);
      await onTeam(season.u12.id, p.id, '2026-08-15');
    }
    clock.advance(11 * MIN);
    const r = await sweepNow();
    expect(r.returned).toEqual([{ id: send.id, why: 'AUDIENCE_GREW' }]);
    expect(await sendRow(send.id)).toMatchObject({ status: 'draft', scheduled_at: null, frozen_at: null, error: expect.stringContaining('3 when scheduled, 9 now') });
    expect(w.queue.bodies).toHaveLength(0);
    expect(await w.rows(`SELECT 1 FROM mail_recipients WHERE send_id = $1`, [send.id])).toHaveLength(0);
  });

  it('a few more people are fine (up to 5 over)', async () => {
    const { send, season } = await scheduled(10);
    for (let i = 0; i < 5; i++) {
      const p = await mkPerson({ first_name: 'Riley', last_name: 'Roe', is_player: true });
      await ownAddress(p.id, `riley${i}.roe@example.test`);
      await onTeam(season.u12.id, p.id, '2026-08-15');
    }
    clock.advance(11 * MIN);
    expect((await sweepNow()).started).toEqual([send.id]);
  });

  it('are not started late: over an hour after the time they go back to draft', async () => {
    const { send } = await scheduled(10);
    clock.advance((10 + 61) * MIN);
    const r = await sweepNow();
    expect(r.returned).toEqual([{ id: send.id, why: 'missed' }]);
    expect(await sendRow(send.id)).toMatchObject({ status: 'draft', error: expect.stringContaining('missed') });
    expect(w.queue.bodies).toHaveLength(0);
  });

  it('wait while sending is switched off or the kill switch is on, then start when it clears inside the hour', async () => {
    const { send } = await scheduled(10);
    clock.advance(11 * MIN);
    process.env.MAIL_SEND_MODE = 'off';
    expect((await sweepNow()).waiting).toEqual([send.id]);
    process.env.MAIL_SEND_MODE = 'live';
    await setKill(getStore(), true, 'test', 'staff');
    expect((await sweepNow()).waiting).toEqual([send.id]);
    expect((await sendRow(send.id)).status).toBe('scheduled');
    await setKill(getStore(), false, null, 'admin');
    clock.advance(20 * MIN);
    expect((await sweepNow()).started).toEqual([send.id]);
  });

  it('with nothing switched on, the sweeper alone mails nobody: only the queue gets messages', async () => {
    await scheduled(10);
    clock.advance(11 * MIN);
    await sweepNow();
    expect(w.ses.calls).toHaveLength(0);
  });

  it('a blocker that appeared (the sender was switched off) sends it back to draft with the reason', async () => {
    const { send } = await scheduled(10);
    const sender = (await api().get('/senders').set(manager())).body.data[0];
    await getStore().query(`UPDATE mail_senders SET active = FALSE WHERE id = $1`, [sender.id]);
    clock.advance(11 * MIN);
    const r = await sweepNow();
    expect(r.returned[0].why).toBe('SENDER_INACTIVE');
    expect((await sendRow(send.id)).status).toBe('draft');
  });

  it('start without MAIL_TOKEN_KEY (the sweeper has none): the send worker, which has it, signs the links', async () => {
    const { send } = await scheduled(10);
    const key = process.env.MAIL_TOKEN_KEY;
    delete process.env.MAIL_TOKEN_KEY;
    clock.advance(11 * MIN);
    expect((await sweepNow()).started).toEqual([send.id]);
    process.env.MAIL_TOKEN_KEY = key;
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
  });

  it('a start that runs out of time stops cleanly; the next run finishes it and nobody is queued twice', async () => {
    const { send } = await scheduled(10);
    clock.advance(11 * MIN);
    const r = await sweepNow({ deadline: Date.now() - 1 });
    expect(r.deferred).toEqual([send.id]);
    expect((await sendRow(send.id)).status).toBe('scheduled');
    expect(w.queue.bodies).toHaveLength(0);
    expect((await sweepNow()).started).toEqual([send.id]);
    expect(w.queue.bodies).toHaveLength(3);
  });

  it('a start that died after freezing (queue down) is finished by a later run: its rows are queued once the 2 minutes are over', async () => {
    const { send } = await scheduled(10);
    clock.advance(11 * MIN);
    const down = { async sendBatch() { throw new Error('queue down'); } };
    await expect(sweepNow({ queue: down })).rejects.toThrow('queue down');
    expect((await sendRow(send.id)).status).toBe('queued');
    expect(await w.statuses(send.id)).toEqual({ pending: 3 });
    await getStore().query(`UPDATE mail_recipients SET updated_at = $2 WHERE send_id = $1`, [send.id, new Date(clock.now().getTime() - 3 * MIN).toISOString()]);
    expect((await sweepNow()).requeued).toBe(3);
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
    expect((await sendRow(send.id)).status).toBe('sent');
  });
});

describe('stuck rows (U12)', () => {
  async function sending() {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    await w.go(send.id);
    w.ses.reset();
    return send;
  }
  const age = (sendId: string, address: string, minutes: number) =>
    getStore().query(`UPDATE mail_recipients SET status = 'sending', updated_at = $3 WHERE send_id = $1 AND address_norm = $2`, [sendId, address, new Date(clock.now().getTime() - minutes * MIN).toISOString()]);

  it(`a row in sending for ${STUCK_MINUTES} minutes becomes unknown, a newer one is left alone, and nothing is resent`, async () => {
    const send = await sending();
    await age(send.id, MAIL.dad, STUCK_MINUTES + 1);
    await age(send.id, MAIL.mom, STUCK_MINUTES - 5);
    w.queue.bodies.length = 0;
    const r = await sweepNow();
    expect(r.unknown).toBe(1);
    const st = await w.statuses(send.id);
    expect(st).toEqual({ pending: 1, sending: 1, unknown: 1 });
    expect((await w.rows(`SELECT error FROM mail_recipients WHERE address_norm = $1 AND send_id = $2`, [MAIL.dad, send.id]))[0].error).toMatch(/never resent by itself/);
    expect(w.ses.calls).toHaveLength(0);
    expect(await w.rows(`SELECT event FROM mail_send_log WHERE send_id = $1 AND event = 'rows_unknown'`, [send.id])).toHaveLength(1);
  });

  it('the send finishes once the only open rows are unknown', async () => {
    const send = await sending();
    await w.drain();
    await age(send.id, MAIL.dad, 40);
    await getStore().query(`UPDATE mail_sends SET status = 'sending', finished_at = NULL WHERE id = $1`, [send.id]);
    const r = await sweepNow();
    expect(r.unknown).toBe(1);
    expect((await sendRow(send.id)).status).toBe('sent');
    expect(await w.statuses(send.id)).toMatchObject({ unknown: 1, sent: 2 });
  });

  it('an unknown row is never queued again by the sweeper', async () => {
    const send = await sending();
    await age(send.id, MAIL.dad, 40);
    await sweepNow();
    w.queue.bodies.length = 0;
    clock.advance(10 * 60 * MIN);
    await sweepNow();
    expect(w.queue.bodies.map((b) => JSON.parse(b).recipient_id)).not.toContain((await w.rows(`SELECT id FROM mail_recipients WHERE send_id = $1 AND status = 'unknown'`, [send.id]))[0].id);
  });
});

describe('re-queue', () => {
  async function running() {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    await w.go(send.id);
    return send;
  }
  const setRows = (sendId: string, set: string, params: unknown[] = []) => getStore().query(`UPDATE mail_recipients SET ${set} WHERE send_id = $1 AND status = 'pending'`, [sendId, ...params]);

  it('rows a worker gave back (enqueued_at empty) go on the queue again, once they are older than 2 minutes', async () => {
    const send = await running();
    w.queue.bodies.length = 0;
    await setRows(send.id, `enqueued_at = NULL, updated_at = $2`, [new Date(clock.now().getTime() - 3 * MIN).toISOString()]);
    expect((await sweepNow()).requeued).toBe(3);
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
  });

  it('a row given back a moment ago is left to the start that may still be queueing it', async () => {
    const send = await running();
    w.queue.bodies.length = 0;
    await setRows(send.id, `enqueued_at = NULL, updated_at = $2`, [new Date(clock.now().getTime() - 30_000).toISOString()]);
    expect((await sweepNow()).requeued).toBe(0);
  });

  it(`a queue message that is ${LOST_HOURS} hours old is treated as lost, but not for a row that already failed 4 times`, async () => {
    const send = await running();
    w.queue.bodies.length = 0;
    const old = new Date(clock.now().getTime() - (LOST_HOURS + 1) * 60 * MIN).toISOString();
    await setRows(send.id, `enqueued_at = $2, updated_at = $2`, [old]);
    await getStore().query(`UPDATE mail_recipients SET attempts = 4 WHERE send_id = $1 AND address_norm = $2`, [send.id, MAIL.dad]);
    clock.advance(10 * MIN);
    expect((await sweepNow()).requeued).toBe(2);
  });

  it('a paused send is not re-queued, and a canceled one never is', async () => {
    const send = await running();
    w.queue.bodies.length = 0;
    await setRows(send.id, `enqueued_at = NULL, updated_at = $2`, [new Date(clock.now().getTime() - 5 * MIN).toISOString()]);
    await api().post(`/sends/${send.id}/pause`).set(manager()).send({});
    expect((await sweepNow()).requeued).toBe(0);
    await api().post(`/sends/${send.id}/cancel`).set(manager()).send({});
    expect((await sweepNow()).requeued).toBe(0);
  });
});

describe('the Lambda entry and the rule that the sweeper never sends', () => {
  it('runs a sweep for {action: sweep} and ignores any other event', async () => {
    expect(await handler({ action: 'nothing' } as any)).toEqual({ ignored: true });
    expect(await handler({} as any)).toEqual({ ignored: true });
    const r: any = await handler({ action: 'sweep' });
    expect(r).toMatchObject({ started: [], unknown: 0, requeued: 0 });
  });

  it('sweep.ts and sweeper-lambda.ts import neither the send gate nor the worker nor SES', () => {
    for (const f of ['src/lib/sweep.ts', 'src/sweeper-lambda.ts', 'src/lib/schedule.ts', 'src/routes/schedule.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
      const imports = src.split('\n').filter((l) => /^\s*import /.test(l)).join('\n');
      expect(imports).not.toMatch(new RegExp(['ses\\.js', 'worker/send', 'client-ses' + 'v2', 'send-deps', 'send-message'].join('|')));
    }
  });
});
