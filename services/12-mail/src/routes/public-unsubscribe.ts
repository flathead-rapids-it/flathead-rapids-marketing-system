// Public unsubscribe routes (no sign-in). Served at /mail/v1/public/... behind the API Gateway route
// "ANY /mail/v1/public/{proxy+}" (5 requests a second, burst 10).
//
//   GET  /public/unsubscribe/:token            what the page shows. NEVER changes anything (mail scanners open every link).
//   POST /public/unsubscribe/:token            one-click, RFC 8058. Body exactly "List-Unsubscribe=One-Click". Reason "not_asked".
//   POST /public/unsubscribe/:token/opt-out    from the page. Body {reason_code, reason_text?}. Writes the opt-out and the reason together.
//   POST /public/unsubscribe/:token/undo       "Undo" on the done page. Removes only link and one_click opt-outs.
//
// Rules:
//  - The token names an ADDRESS, never a person. Opt-out is per address and covers everyone who shares it.
//  - Any bad token (shape, signature, unknown key, wrong purpose, expired, unknown address) gets the same 404.
//  - The full address is never returned. Nothing is logged except the contact point id.
//  - While MAIL_SEND_MODE is off (or unset) every public route answers 503 and writes nothing. A half-built route
//    that reaches the web before go-live stays shut.
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { getStore } from '../lib/db.js';
import { HttpError, badRequest } from '../lib/errors.js';
import { h } from '../lib/http.js';
import { allow } from '../lib/ratelimit.js';
import { skipReason } from '../lib/skip.js';
import { ASKED_REASONS, RECIPIENT_SOURCES, addSuppression, contactById, maskAddress, suppressionsFor, undoRecipientOptOut, type Contact, type Reason } from '../lib/suppress.js';
import { verifyToken, type TokenClaims } from '../lib/token.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

export const REASON_LABELS: Record<string, string> = {
  too_many: 'Too many emails',
  not_relevant: 'Not relevant to me',
  child_left: 'My child left the club',
  never_signed_up: 'I never signed up',
  other: 'Other',
  prefer_not_to_say: 'Prefer not to say',
};

const mailIsOn = () => ['dryrun', 'allowlist', 'live'].includes(String(process.env.MAIL_SEND_MODE ?? '').toLowerCase());

/** The caller's address as API Gateway saw it: the LAST entry of x-forwarded-for (earlier ones can be typed by the caller). */
const callerKey = (req: Request): string => {
  const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff[xff.length - 1] ?? req.socket?.remoteAddress ?? 'unknown';
};

const tooMany = () => new HttpError(429, 'RATE_LIMITED', 'Too many tries. Please wait a minute and try again.');

router.use('/public', (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'OPTIONS') return next();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!mailIsOn()) return next(new HttpError(503, 'NOT_AVAILABLE', 'This page is not open yet.'));
  const read = req.method === 'GET';
  const ip = callerKey(req);
  if (!allow(`${read ? 'r' : 'w'}:${ip}`, read ? 60 : 20, 60_000)) {
    res.setHeader('Retry-After', '60');
    return next(tooMany());
  }
  next();
});

const invalid = () => new HttpError(404, 'NOT_FOUND', 'This link is not valid.');

async function resolve(req: Request): Promise<{ claims: TokenClaims; contact: Contact }> {
  const claims = verifyToken(req.params.token, 'unsub');
  if (!claims) throw invalid();
  const contact = await contactById(getStore(), claims.contactPointId);
  if (!contact) throw invalid();
  return { claims, contact };
}

/** A second cap per token on every write, so one leaked link cannot be hammered. */
function writeGuard(req: Request, res: Response): void {
  if (!allow(`t:${String(req.params.token).slice(-40)}`, 10, 60_000)) {
    res.setHeader('Retry-After', '60');
    throw tooMany();
  }
}

async function view(contact: Contact) {
  const rows = await suppressionsFor(getStore(), contact);
  return {
    address_masked: maskAddress(contact.address),
    channel: contact.channel,
    state: skipReason('marketing', rows) ? 'unsubscribed' : 'subscribed',
    can_undo: rows.some((r) => r.scope === 'marketing' && RECIPIENT_SOURCES.includes(r.source)),
  };
}

router.get('/public/unsubscribe/:token', h(async (req, res) => {
  const { contact } = await resolve(req);
  res.json({ data: { ...(await view(contact)), reasons: ASKED_REASONS.map((code) => ({ code, label: REASON_LABELS[code] })) } });
}));

// One-click (RFC 8058). Mail apps send: POST, Content-Type application/x-www-form-urlencoded, body "List-Unsubscribe=One-Click".
router.post('/public/unsubscribe/:token', express.urlencoded({ extended: false, limit: '1kb' }), h(async (req, res) => {
  writeGuard(req, res);
  if (!req.is('application/x-www-form-urlencoded')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a form post.');
  const keys = Object.keys(req.body ?? {});
  if (keys.length !== 1 || req.body['List-Unsubscribe'] !== 'One-Click') throw badRequest('Body must be List-Unsubscribe=One-Click');
  const { claims, contact } = await resolve(req);
  await inTransaction(getStore(), (q) => addSuppression(q, { contact, scope: 'marketing', source: 'one_click', reason_code: 'not_asked', send_id: claims.sendId }));
  res.json({ data: { state: 'unsubscribed' } }); // 200 also when the address was already unsubscribed
}));

router.post('/public/unsubscribe/:token/opt-out', h(async (req, res) => {
  writeGuard(req, res);
  if (!req.is('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send JSON.');
  const b = bodyObject(req.body);
  onlyKeys(b, ['reason_code', 'reason_text']);
  const reason = oneOf(b.reason_code, 'reason_code', ASKED_REASONS, { required: true }) as Reason;
  const reasonText = reason === 'other' ? text(b.reason_text, 'reason_text', { max: 200 }) : undefined;
  const { claims, contact } = await resolve(req);
  await inTransaction(getStore(), (q) => addSuppression(q, { contact, scope: 'marketing', source: 'link', reason_code: reason, reason_text: reasonText, send_id: claims.sendId }));
  res.json({ data: await view(contact) });
}));

router.post('/public/unsubscribe/:token/undo', h(async (req, res) => {
  writeGuard(req, res);
  const { claims, contact } = await resolve(req);
  const { removed } = await inTransaction(getStore(), (q) => undoRecipientOptOut(q, contact, claims.sendId));
  const v = await view(contact);
  // removed is 0 when there was nothing to undo, or when the block is not the recipient's to lift (bounce, complaint, staff).
  res.json({ data: { ...v, undone: removed > 0 } });
}));
