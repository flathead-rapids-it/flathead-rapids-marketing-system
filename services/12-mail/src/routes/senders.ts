// From addresses. Two are seeded by migration 008: news@ (marketing) and office@ (guaranteed), both on flatheadrapids.com.
// Reading is for staff. Changing is admin only, because a sender decides which kind of mail can go from which address.
import { Router } from 'express';
import { actorOf, adminOnly, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { bodyObject, bool, normEmail, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

const COLS = 'id, channel, kind, sender_ref, from_address, display_name, reply_to, registration_ref, registration_status, active, created_by, created_at, updated_at';
export const SENDER_DOMAIN = 'flatheadrapids.com';

/** SES IAM allows only the From addresses in MAIL_FROM_ADDRESSES (M1). A sender outside that list could never send. */
function assertSendable(from: string) {
  const allowed = (process.env.MAIL_FROM_ADDRESSES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(from)) throw unprocessable('FROM_NOT_ALLOWED', `${from} is not in the allowed From addresses (${allowed.join(', ')}). Add it in infra first.`);
}

function replyTo(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const e = normEmail(v);
  if (!e) throw badRequest('reply_to must be one email address, or empty for none');
  return e;
}

router.get('/senders', staff(), h(async (_req, res) => {
  const { rows } = await getStore().query(`SELECT ${COLS} FROM mail_senders ORDER BY kind, sender_ref`);
  res.json({ data: rows });
}));

// POST /senders { kind, sender_ref (the part before @), display_name, reply_to? }
router.post('/senders', adminOnly(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['kind', 'sender_ref', 'display_name', 'reply_to']);
  const kind = oneOf(b.kind, 'kind', ['marketing', 'guaranteed'] as const, { required: true })!;
  const ref = text(b.sender_ref, 'sender_ref', { required: true, max: 64 })!.toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(ref)) throw badRequest('sender_ref is the part before @: letters, digits, dot, dash, underscore');
  const from = `${ref}@${SENDER_DOMAIN}`;
  assertSendable(from);
  const { rows: dup } = await getStore().query(`SELECT id FROM mail_senders WHERE channel = 'email' AND sender_ref = $1`, [ref]);
  if (dup[0]) throw badRequest(`${from} already exists`, 'SENDER_EXISTS');
  const { rows } = await getStore().query(
    `INSERT INTO mail_senders (channel, kind, sender_ref, from_address, display_name, reply_to, created_by) VALUES ('email', $1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
    [kind, ref, from, text(b.display_name, 'display_name', { required: true, max: 100 }), replyTo(b.reply_to) ?? null, actorOf(req)]);
  res.status(201).json({ data: rows[0] });
}));

// PATCH /senders/:id { display_name?, reply_to?, active? }. The address and the kind never change: make a new sender.
router.patch('/senders/:id', adminOnly(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['display_name', 'reply_to', 'active']);
  const name = text(b.display_name, 'display_name', { max: 100 });
  const rt = replyTo(b.reply_to);
  const active = bool(b.active, 'active');
  if (name === undefined && rt === undefined && active === undefined) throw badRequest('Nothing to change');
  const { rows } = await getStore().query(
    `UPDATE mail_senders SET display_name = COALESCE($2, display_name), reply_to = CASE WHEN $3::boolean THEN $4::text ELSE reply_to END, active = COALESCE($5, active), updated_at = NOW() WHERE id = $1 RETURNING ${COLS}`,
    [id, name ?? null, rt !== undefined, rt ?? null, active ?? null]);
  if (!rows[0]) throw notFound('Sender');
  res.json({ data: rows[0] });
}));
