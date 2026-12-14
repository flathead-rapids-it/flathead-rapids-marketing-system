// The global kill switch (one row, id 'global') and the send log (append only).
// The row is read by the send gate (lib/ses.ts) before every message. A missing row means "not paused".
// Out-of-band levers that work when the database is down are in docs/mail.md (M1): disable the two SES configuration sets, or attach the deny policy.
import type { Queryable } from './db.js';

export async function isKilled(q: Queryable): Promise<boolean> {
  const r = (await q.query(`SELECT paused FROM mail_send_control WHERE id = 'global'`)).rows[0];
  return r?.paused === true;
}

export async function killState(q: Queryable): Promise<{ paused: boolean; reason: string | null; set_by: string | null; updated_at: string | null }> {
  const r = (await q.query(`SELECT paused, reason, set_by, updated_at FROM mail_send_control WHERE id = 'global'`)).rows[0];
  return r ? { paused: r.paused, reason: r.reason, set_by: r.set_by, updated_at: r.updated_at } : { paused: false, reason: null, set_by: null, updated_at: null };
}

export async function setKill(q: Queryable, paused: boolean, reason: string | null, actor: string): Promise<void> {
  await q.query(
    `INSERT INTO mail_send_control (id, paused, reason, set_by, updated_at) VALUES ('global', $1, $2, $3, NOW())
     ON CONFLICT (id) DO UPDATE SET paused = $1, reason = $2, set_by = $3, updated_at = NOW()`,
    [paused, reason, actor]
  );
  await sendLog(q, null, paused ? 'kill_switch_on' : 'kill_switch_off', { reason }, actor);
}

export async function sendLog(q: Queryable, sendId: string | null, event: string, detail: Record<string, unknown>, actor: string | null): Promise<void> {
  await q.query(`INSERT INTO mail_send_log (send_id, event, detail, actor) VALUES ($1, $2, $3, $4)`, [sendId, event, JSON.stringify(detail), actor]);
}
