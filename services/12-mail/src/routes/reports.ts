// Reports (M7b): what happened to a send. Read only. Every number is computed from mail_recipients.status (one status per
// address, so the numbers add up) and from mail_events (opens, clicks, soft bounces). Nothing is stored as a counter.
// Order of the answer: delivered, bounced, complained first. Opens and clicks come after, labelled as estimates.
import { Router } from 'express';
import { staff } from '../lib/auth.js';
import { now } from '../lib/clock.js';
import { getStore } from '../lib/db.js';
import { badRequest } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { trackingOn } from '../lib/send-message.js';
import { getSend } from '../lib/sends.js';
import { date, oneOf } from '../lib/validate.js';

export const router = Router();

const MAILED = ['sent', 'delivered', 'bounced', 'complained'];
const rate = (n: number, of: number): number | null => (of > 0 ? Math.round((n / of) * 10000) / 10000 : null);

export async function sendReport(sendId: string) {
  const q = getStore();
  const send = await getSend(q, sendId);
  const st: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  for (const r of (await q.query(`SELECT status, skip_reason, COUNT(*)::int AS n FROM mail_recipients WHERE send_id = $1 GROUP BY status, skip_reason`, [sendId])).rows) {
    st[r.status] = (st[r.status] ?? 0) + r.n;
    if (r.skip_reason) skipped[r.skip_reason] = (skipped[r.skip_reason] ?? 0) + r.n;
  }
  const n = (k: string) => st[k] ?? 0;
  const mailed = MAILED.reduce((a, k) => a + n(k), 0);

  const ev: Record<string, { events: number; recipients: number }> = {};
  for (const r of (await q.query(`SELECT event_type, COUNT(*)::int AS events, COUNT(DISTINCT recipient_id)::int AS recipients FROM mail_events WHERE send_id = $1 GROUP BY event_type`, [sendId])).rows) {
    ev[r.event_type] = { events: r.events, recipients: r.recipients };
  }
  const bounceKinds = (await q.query(
    `SELECT detail->>'bounce_type' AS bounce_type, detail->>'sub_type' AS sub_type, COUNT(*)::int AS n FROM mail_events WHERE send_id = $1 AND event_type = 'bounce' GROUP BY 1, 2 ORDER BY n DESC, 1, 2`, [sendId])).rows;
  const complaintKinds = (await q.query(
    `SELECT detail->>'feedback_type' AS feedback_type, COUNT(*)::int AS n FROM mail_events WHERE send_id = $1 AND event_type = 'complaint' GROUP BY 1 ORDER BY n DESC, 1`, [sendId])).rows;
  const links = (await q.query(
    `SELECT detail->>'link' AS link, COUNT(*)::int AS clicks, COUNT(DISTINCT recipient_id)::int AS recipients FROM mail_events WHERE send_id = $1 AND event_type = 'click' GROUP BY 1 ORDER BY clicks DESC, 1 LIMIT 10`, [sendId])).rows;

  return {
    send: { id: send.id, name: send.name, type: send.type, status: send.status, pause_reason: send.pause_reason, subject: send.subject, scheduled_at: send.scheduled_at, started_at: send.started_at, finished_at: send.finished_at, frozen_at: send.frozen_at },
    // 1. The three numbers that matter first. Rates are of the mails SES accepted.
    headline: {
      to_mail: send.recipient_count ?? 0,
      mailed,
      delivered: n('delivered'),
      bounced: n('bounced'),
      complained: n('complained'),
      delivered_rate: rate(n('delivered'), mailed),
      bounce_rate: rate(n('bounced'), mailed),
      complaint_rate: rate(n('complained'), mailed),
    },
    // 2. Everything else about the rows, so the whole list adds up: to_mail = mailed + the rest below.
    other: {
      accepted_no_result_yet: n('sent'), pending: n('pending'), sending: n('sending'), failed: n('failed'), unknown: n('unknown'), dry: n('dry'),
      skipped: n('skipped'), skipped_by_reason: skipped,
    },
    bounces: { permanent: n('bounced'), soft_events: bounceKinds.filter((b) => b.bounce_type !== 'Permanent').reduce((a, b) => a + b.n, 0), kinds: bounceKinds },
    complaints: { total: n('complained'), kinds: complaintKinds },
    // 3. After: engagement. Open and click events exist only when SES tracking is switched on for the configuration sets (MAIL_TRACKING=1).
    engagement: {
      tracking_on: trackingOn(),
      /** Of delivered mails: the share of people who clicked or opened. Null until something was delivered. */
      clicked_rate: rate(ev.click?.recipients ?? 0, n('delivered')),
      opened_rate: rate(ev.open?.recipients ?? 0, n('delivered')),
      opens_estimated: { recipients: ev.open?.recipients ?? 0, events: ev.open?.events ?? 0 },
      clicks_estimated: { recipients: ev.click?.recipients ?? 0, events: ev.click?.events ?? 0, top_links: links },
      note: 'Opens are not reliable: some mail apps load every image for the reader, and others block images. Clicks are reliable, though a mail scanner can click a link too. Both are zero while tracking is off.',
    },
    delays: ev.delivery_delay?.events ?? 0,
  };
}

router.get('/sends/:id/report', staff(), h(async (req, res) => {
  res.json({ data: await sendReport(uuid(req.params.id, 'id')) });
}));

const DAY = 86_400_000;
const MAX_DAYS = 366;

/**
 * `from` and `to` are calendar days (YYYY-MM-DD, UTC), both included. Either one may be missing.
 * In /reports/totals they default to the last 30 days. In /reports/sends a missing one leaves that side open.
 */
function dayRange(req: { query: Record<string, unknown> }, defaults: boolean): { from?: string; to?: string; fromTs?: string; toTs?: string } {
  let from = date(req.query.from, 'from');
  let to = date(req.query.to, 'to');
  if (defaults) {
    to ??= now().toISOString().slice(0, 10);
    from ??= new Date(Date.parse(`${to}T00:00:00Z`) - 29 * DAY).toISOString().slice(0, 10);
  }
  if (from && to) {
    if (from > to) throw badRequest('from must not be after to');
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY + 1 > MAX_DAYS) throw badRequest(`The range can be at most ${MAX_DAYS} days`);
  }
  // `to` is a whole day, so the end is the start of the next day (exclusive).
  return { from, to, fromTs: from && `${from}T00:00:00Z`, toTs: to && new Date(Date.parse(`${to}T00:00:00Z`) + DAY).toISOString() };
}

/**
 * The newest sends that left draft, each with its three headline numbers.
 * `from` and `to` (days) keep the sends whose started_at falls in the range. A send that has not started has no started_at and is left out
 * as soon as either one is given.
 */
router.get('/reports/sends', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 20, 100);
  const { fromTs, toTs } = dayRange(req, false);
  const { rows } = await getStore().query(
    `SELECT s.id, s.name, s.type, s.status, s.pause_reason, s.scheduled_at, s.started_at, s.finished_at, s.recipient_count,
            COUNT(r.id) FILTER (WHERE r.status IN ('sent', 'delivered', 'bounced', 'complained'))::int AS mailed,
            COUNT(r.id) FILTER (WHERE r.status = 'delivered')::int AS delivered,
            COUNT(r.id) FILTER (WHERE r.status = 'bounced')::int AS bounced,
            COUNT(r.id) FILTER (WHERE r.status = 'complained')::int AS complained
     FROM mail_sends s LEFT JOIN mail_recipients r ON r.send_id = s.id
     WHERE s.status <> 'draft' AND ($3::timestamptz IS NULL OR s.started_at >= $3) AND ($4::timestamptz IS NULL OR s.started_at < $4)
     GROUP BY s.id ORDER BY s.created_at DESC, s.id LIMIT $1 OFFSET $2`, [limit, offset, fromTs ?? null, toTs ?? null]);
  res.json({ data: rows.map((r) => ({ ...r, delivered_rate: rate(r.delivered, r.mailed), bounce_rate: rate(r.bounced, r.mailed), complaint_rate: rate(r.complained, r.mailed) })), limit, offset });
}));

/**
 * One set of numbers for a period (the Overview and Reports screens). Every send that left draft and started in the range counts.
 * mailed, delivered, bounced, complained: recipient rows of those sends (one status per address). Rates are of `mailed`.
 * clicked, opened: recipients of those sends with at least one click or open event (opens are an estimate).
 * opted_out: addresses that opted out themselves (mail_contact_events, event opt_out) with created_at in the range.
 */
router.get('/reports/totals', staff(), h(async (req, res) => {
  const { from, to, fromTs, toTs } = dayRange(req, true);
  const q = getStore();
  const range = [fromTs, toTs];
  const sends = (await q.query(`SELECT COUNT(*)::int AS n FROM mail_sends WHERE status <> 'draft' AND started_at >= $1 AND started_at < $2`, range)).rows[0].n;
  const st = (await q.query(
    `SELECT r.status, COUNT(*)::int AS n FROM mail_recipients r JOIN mail_sends s ON s.id = r.send_id
     WHERE s.status <> 'draft' AND s.started_at >= $1 AND s.started_at < $2 GROUP BY r.status`, range)).rows;
  const n = (k: string) => st.find((r) => r.status === k)?.n ?? 0;
  const mailed = MAILED.reduce((a, k) => a + n(k), 0);
  const ev: Record<string, number> = {};
  for (const r of (await q.query(
    `SELECT e.event_type, COUNT(DISTINCT e.recipient_id)::int AS recipients FROM mail_events e JOIN mail_sends s ON s.id = e.send_id
     WHERE e.event_type IN ('click', 'open') AND s.status <> 'draft' AND s.started_at >= $1 AND s.started_at < $2 GROUP BY e.event_type`, range)).rows) ev[r.event_type] = r.recipients;
  const optedOut = (await q.query(
    `SELECT COUNT(DISTINCT contact_point_id)::int AS n FROM mail_contact_events WHERE event = 'opt_out' AND created_at >= $1 AND created_at < $2`, range)).rows[0].n;
  res.json({ data: {
    from, to, sends, mailed, delivered: n('delivered'), bounced: n('bounced'), complained: n('complained'),
    clicked: ev.click ?? 0, opened: ev.open ?? 0, opted_out: optedOut,
    rates: { delivered: rate(n('delivered'), mailed), bounced: rate(n('bounced'), mailed), complained: rate(n('complained'), mailed) },
    tracking_on: trackingOn(),
  } });
}));

/** The raw events of one send, newest first. For a person looking into one bounce. */
router.get('/sends/:id/events', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await getSend(getStore(), id);
  const { limit, offset } = paging(req, 100, 500);
  const type = oneOf(req.query.type, 'type', ['send', 'delivery', 'bounce', 'complaint', 'delivery_delay', 'reject', 'rendering_failure', 'open', 'click'] as const);
  const { rows } = await getStore().query(
    `SELECT id, recipient_id, event_type, address_norm AS address, occurred_at, detail FROM mail_events WHERE send_id = $1 ${type ? 'AND event_type = $4' : ''} ORDER BY occurred_at DESC, id LIMIT $2 OFFSET $3`,
    type ? [id, limit, offset, type] : [id, limit, offset]);
  res.json({ data: rows, limit, offset });
}));
