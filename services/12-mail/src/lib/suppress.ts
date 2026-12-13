// Reading and writing suppressions (opt-outs). Shared by the public unsubscribe routes, the staff routes, the address
// list and, later, the SES events worker (M9). Always keyed by the address: (channel, address_norm, scope).
import type { Queryable } from './db.js';
import type { SuppressionScope, SuppressionSource } from './skip.js';

export const REASONS = ['too_many', 'not_relevant', 'child_left', 'never_signed_up', 'other', 'prefer_not_to_say', 'not_asked'] as const;
export type Reason = (typeof REASONS)[number];
/** What a person may pick on the page. not_asked is only for one-click, where the mail app cannot ask. */
export const ASKED_REASONS = REASONS.filter((r) => r !== 'not_asked') as readonly Reason[];

/** The recipient's own opt-outs: the only rows the recipient may undo. */
export const RECIPIENT_SOURCES: readonly SuppressionSource[] = ['link', 'one_click'];

export interface Contact { id: string; channel: 'email' | 'sms'; address: string; address_norm: string }

export async function contactById(q: Queryable, id: string): Promise<Contact | null> {
  const { rows } = await q.query(`SELECT id, channel, address, address_norm FROM contact_points WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

/** j***@gmail.com. Never the whole local part. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}

export async function suppressionsFor(q: Queryable, c: Pick<Contact, 'channel' | 'address_norm'>): Promise<any[]> {
  const { rows } = await q.query(
    `SELECT id, scope, source, reason_code, reason_text, send_id, set_by, created_at FROM mail_suppressions WHERE channel = $1 AND address_norm = $2 ORDER BY created_at, id`,
    [c.channel, c.address_norm]
  );
  return rows;
}

export interface AddInput {
  contact: Contact;
  scope: SuppressionScope;
  source: SuppressionSource;
  reason_code: Reason;
  reason_text?: string | null;
  send_id?: string | null;
  set_by?: string | null;
  person_id?: string | null;
}

/**
 * Adds a suppression. Safe to repeat (a double click, a mail app that POSTs twice, SES sending an event twice).
 * An existing row is kept, with two exceptions:
 *  - a recipient row (link, one_click) is upgraded when staff, a bounce or a complaint arrives for the same scope, so the recipient can no longer undo it;
 *  - a one_click row (reason not_asked) takes the reason the person picks on the page afterwards.
 * Returns whether a row was created.
 */
export async function addSuppression(q: Queryable, a: AddInput): Promise<{ created: boolean; row: any }> {
  const { contact: c } = a;
  const ins = await q.query(
    `INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code, reason_text, send_id, set_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (channel, address_norm, scope) DO NOTHING RETURNING id, scope, source, reason_code, created_at`,
    [c.channel, c.address_norm, c.id, a.scope, a.source, a.reason_code, a.reason_text ?? null, a.send_id ?? null, a.set_by ?? null]
  );
  let created = false;
  let row = ins.rows[0];
  if (row) created = true;
  else {
    const cur = (await q.query(`SELECT id, scope, source, reason_code, created_at FROM mail_suppressions WHERE channel = $1 AND address_norm = $2 AND scope = $3`, [c.channel, c.address_norm, a.scope])).rows[0];
    row = cur;
    if (cur && RECIPIENT_SOURCES.includes(cur.source) && !RECIPIENT_SOURCES.includes(a.source)) {
      row = (await q.query(
        `UPDATE mail_suppressions SET source = $2, reason_code = $3, reason_text = $4, set_by = $5, updated_at = NOW() WHERE id = $1 RETURNING id, scope, source, reason_code, created_at`,
        [cur.id, a.source, a.reason_code, a.reason_text ?? null, a.set_by ?? null]
      )).rows[0];
    } else if (cur && RECIPIENT_SOURCES.includes(cur.source) && RECIPIENT_SOURCES.includes(a.source) && cur.reason_code === 'not_asked' && a.reason_code !== 'not_asked') {
      row = (await q.query(
        `UPDATE mail_suppressions SET reason_code = $2, reason_text = $3, updated_at = NOW() WHERE id = $1 RETURNING id, scope, source, reason_code, created_at`,
        [cur.id, a.reason_code, a.reason_text ?? null]
      )).rows[0];
    }
  }
  const upgraded = !created && row && row.source === a.source && !RECIPIENT_SOURCES.includes(a.source);
  if (created || upgraded) await addEvent(q, { contact_point_id: c.id, channel: c.channel, event: eventFor(a.source), scope: a.scope, source: a.source, reason_code: a.reason_code, send_id: a.send_id, person_id: a.person_id, actor: a.set_by });
  return { created, row };
}

const eventFor = (s: SuppressionSource) => (s === 'bounce' ? 'bounce' : s === 'complaint' ? 'complaint' : s === 'staff' ? 'staff_added' : 'opt_out');

export async function addEvent(
  q: Queryable,
  e: { contact_point_id: string; channel: string; event: string; scope?: string | null; source?: string | null; reason_code?: string | null; send_id?: string | null; person_id?: string | null; actor?: string | null }
): Promise<void> {
  await q.query(
    `INSERT INTO mail_contact_events (contact_point_id, channel, event, scope, source, reason_code, send_id, person_id, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.contact_point_id, e.channel, e.event, e.scope ?? null, e.source ?? null, e.reason_code ?? null, e.send_id ?? null, e.person_id ?? null, e.actor ?? null]
  );
}

/**
 * The recipient's undo. Deletes ONLY the marketing rows whose source is link or one_click.
 * A bounce, a complaint and a staff row are never touched, whatever token is presented.
 */
export async function undoRecipientOptOut(q: Queryable, c: Contact, sendId: string | null): Promise<{ removed: number }> {
  const del = await q.query(
    `DELETE FROM mail_suppressions WHERE channel = $1 AND address_norm = $2 AND scope = 'marketing' AND source IN ('link', 'one_click') RETURNING id`,
    [c.channel, c.address_norm]
  );
  const removed = del.rows.length;
  if (removed) await addEvent(q, { contact_point_id: c.id, channel: c.channel, event: 'opt_in', scope: 'marketing', source: 'link', send_id: sendId });
  return { removed };
}

/** Adds `suppressions` and the worst mail state to address rows (rows from the addresses routes). */
export async function attachSuppressions(q: Queryable, rows: any[]): Promise<void> {
  const ids = [...new Set(rows.map((r) => r.contact_point_id))];
  const byCp = new Map<string, any[]>();
  if (ids.length) {
    const { rows: s } = await q.query(
      `SELECT contact_point_id, id, scope, source, reason_code, created_at FROM mail_suppressions WHERE contact_point_id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [ids]
    );
    for (const r of s) byCp.set(r.contact_point_id, [...(byCp.get(r.contact_point_id) ?? []), r]);
  }
  for (const r of rows) r.suppressions = byCp.get(r.contact_point_id) ?? [];
}
