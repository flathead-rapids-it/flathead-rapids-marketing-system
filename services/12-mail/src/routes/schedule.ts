// Scheduling (M7b): put a draft send on the calendar, move it, take it off. The sweeper starts it (src/lib/sweep.ts).
// The audience is NOT frozen here. It is read again at start time, so somebody who opts out after scheduling is skipped.
// The count the person confirmed is stored in the send log; the sweeper refuses to start when the audience has grown past it.
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, HttpError } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { inZone, parseWhen } from '../lib/schedule.js';
import { sendLog } from '../lib/send-control.js';
import { blockers, getSend, planAudience, SEND_COLS } from '../lib/sends.js';
import { getSetting } from '../lib/settings.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, int, onlyKeys } from '../lib/validate.js';

export const router = Router();

/** Switched-off sending and the kill switch do not stop a person from scheduling: they are told, and the send waits (up to the grace time). */
const WARN_ONLY = new Set(['SEND_MODE_OFF', 'KILL_SWITCH_ON']);

router.post('/sends/:id/schedule', staff(), h(async (req, res) => {
  const q = getStore();
  const b = bodyObject(req.body);
  onlyKeys(b, ['scheduled_at', 'expected_count']);
  const send = await getSend(q, uuid(req.params.id, 'id'));
  if (send.status !== 'draft' && send.status !== 'scheduled') throw conflict('BAD_STATE', `A send that is ${send.status} cannot be scheduled`);
  if (send.frozen_at) throw conflict('BAD_STATE', 'This send already started');
  const zone = await getSetting(q, 'timezone');
  const when = parseWhen(b.scheduled_at, zone);
  const expected = int(b.expected_count, 'expected_count', 0, 1000000);
  if (expected === undefined) throw badRequest('expected_count is required: the number you saw on the review screen', 'EXPECTED_COUNT_REQUIRED');

  const plan = await planAudience(q, send);
  const bl = await blockers(q, send, plan);
  const hard = bl.filter((x) => !WARN_ONLY.has(x.code));
  if (hard.length) throw new HttpError(hard[0].status, hard[0].code, hard[0].message);
  if (expected !== plan.addresses.length) throw conflict('COUNT_CHANGED', `The audience now has ${plan.addresses.length} addresses, not ${expected}. Review it again.`);

  const actor = actorOf(req);
  const was = send.status;
  await inTransaction(q, async (t) => {
    const up = await t.query(
      `UPDATE mail_sends SET status = 'scheduled', scheduled_at = $2, error = NULL, updated_by = $3, updated_at = NOW() WHERE id = $1 AND status = $4 AND frozen_at IS NULL`,
      [send.id, when.toISOString(), actor, was]);
    if (!up.rowCount) throw conflict('BAD_STATE', 'The send changed while you were looking. Reload it.');
    await sendLog(t, send.id, 'scheduled', { scheduled_at: when.toISOString(), club_time: inZone(when, zone), zone, expected_count: expected, rescheduled: was === 'scheduled' }, actor);
  });
  const row = (await q.query(`SELECT ${SEND_COLS} FROM mail_sends WHERE id = $1`, [send.id])).rows[0];
  res.json({
    data: { ...row, club_time: inZone(when, zone), zone },
    warnings: bl.filter((x) => WARN_ONLY.has(x.code)).map((x) => ({ code: x.code, message: x.message })),
    note: 'The audience is read again when the send starts. A send starts within 5 minutes of its time.',
  });
}));

router.post('/sends/:id/unschedule', staff(), h(async (req, res) => {
  const q = getStore();
  const send = await getSend(q, uuid(req.params.id, 'id'));
  if (send.status !== 'scheduled') throw conflict('BAD_STATE', `A send that is ${send.status} is not scheduled`);
  const actor = actorOf(req);
  await inTransaction(q, async (t) => {
    const up = await t.query(`UPDATE mail_sends SET status = 'draft', scheduled_at = NULL, updated_by = $2, updated_at = NOW() WHERE id = $1 AND status = 'scheduled'`, [send.id, actor]);
    if (!up.rowCount) throw conflict('BAD_STATE', 'The send changed while you were looking. Reload it.');
    await sendLog(t, send.id, 'unscheduled', {}, actor);
  });
  res.json({ data: await getSend(q, send.id) });
}));
