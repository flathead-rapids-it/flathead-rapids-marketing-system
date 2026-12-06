// Proves an uploader owns an email or phone number.
//   GET  /verify/options  what the page should ask for
//   POST /verify/start    { email } or { phone }  -> sends a 6 digit code
//   POST /verify/check    { id, code }            -> a signed token, valid 90 days
// Codes are stored hashed. Emails, numbers and codes are never logged.
import { Router } from 'express';
import { randomUUID } from 'crypto';
import { db } from '../db/client.js';
import { isUuid } from '../validation.js';
import {
  CODE_TTL_MS, MAX_TRIES, hashCode, hashIp, makeCode, normalizeEmail, normalizePhone, safeEqual, signToken,
  type ContactKind,
} from '../identity.js';
import { awsSender, SenderNotConfigured, type Sender } from '../senders.js';

// Sends per contact and per address, per hour.
export const LIMIT_PER_CONTACT = 5;
export const LIMIT_PER_IP = 20;
const WINDOW_MS = 3600_000;

export const smsOn = (env = process.env) => env.SMS_ENABLED === 'true';
export const identityRequired = (env = process.env) => env.REQUIRE_VERIFIED_CONTACT === 'true';

export function createVerifyRouter(send: Sender = awsSender()) {
  const router = Router();
  const secret = () => process.env.UPLOAD_IDENTITY_SECRET ?? '';

  router.get('/options', (_req, res) => {
    res.json({ required: identityRequired(), email: true, phone: smsOn() });
  });

  router.post('/start', async (req, res) => {
    try {
      if (!secret()) return res.status(503).json({ code: 'NOT_AVAILABLE', message: 'Verification is not available yet.' });
      const { email, phone } = req.body ?? {};
      const kind: ContactKind = phone !== undefined && email === undefined ? 'phone' : 'email';
      if (kind === 'phone' && !smsOn()) return res.status(400).json({ code: 'NOT_AVAILABLE', message: 'Text message codes are not available. Use your email.' });
      const contact = kind === 'email' ? normalizeEmail(email) : normalizePhone(phone);
      if (!contact) {
        return res.status(400).json({
          code: 'BAD_CONTACT',
          message: kind === 'email' ? 'Enter a valid email address.' : 'Enter a valid mobile number.',
        });
      }

      const ip = hashIp(secret(), String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim());
      const since = new Date(Date.now() - WINDOW_MS).toISOString();
      const { rows: byContact } = await db.query('SELECT COUNT(*)::int AS n FROM contact_verifications WHERE contact = $1 AND created_at > $2', [contact, since]);
      const { rows: byIp } = await db.query('SELECT COUNT(*)::int AS n FROM contact_verifications WHERE ip_hash = $1 AND created_at > $2', [ip, since]);
      if (byContact[0].n >= LIMIT_PER_CONTACT || byIp[0].n >= LIMIT_PER_IP) {
        return res.status(429).json({ code: 'RATE_LIMITED', message: 'Too many codes requested. Please wait an hour and try again.' });
      }

      const code = makeCode();
      const id = randomUUID();
      await db.query(
        `INSERT INTO contact_verifications (id, kind, contact, code_hash, ip_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, kind, contact, hashCode(secret(), id, code), ip, new Date(Date.now() + CODE_TTL_MS).toISOString()]
      );

      try {
        await send(kind, contact, code);
      } catch (err) {
        if (err instanceof SenderNotConfigured) return res.status(503).json({ code: 'NOT_AVAILABLE', message: 'Verification is not available yet.' });
        console.error('send code failed', (err as Error)?.name); // error name only: no contact, no code
        return res.status(502).json({ code: 'SEND_FAILED', message: 'We could not send the code. Check the address and try again.' });
      }
      res.status(201).json({ id, expires_in: CODE_TTL_MS / 1000 });
    } catch (err) {
      console.error('verify start failed', (err as Error)?.name);
      res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong. Please try again.' });
    }
  });

  router.post('/check', async (req, res) => {
    try {
      const { id, code } = req.body ?? {};
      if (!secret()) return res.status(503).json({ code: 'NOT_AVAILABLE', message: 'Verification is not available yet.' });
      if (!isUuid(id) || typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
        return res.status(400).json({ code: 'BAD_CODE', message: 'Enter the 6 digit code.' });
      }
      const { rows } = await db.query('SELECT * FROM contact_verifications WHERE id = $1', [id]);
      const v = rows[0];
      if (!v || v.used || new Date(v.expires_at) < new Date()) {
        return res.status(410).json({ code: 'CODE_EXPIRED', message: 'That code has expired. Ask for a new one.' });
      }
      if (v.attempts >= MAX_TRIES) {
        return res.status(429).json({ code: 'TOO_MANY_TRIES', message: 'Too many wrong tries. Ask for a new code.' });
      }
      // Count the try first, so parallel guesses cannot beat the limit.
      const { rows: bumped } = await db.query(
        'UPDATE contact_verifications SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2 AND used = FALSE RETURNING attempts',
        [id, MAX_TRIES]
      );
      if (!bumped[0]) return res.status(429).json({ code: 'TOO_MANY_TRIES', message: 'Too many wrong tries. Ask for a new code.' });

      if (!safeEqual(v.code_hash, hashCode(secret(), id, code.trim()))) {
        const left = MAX_TRIES - bumped[0].attempts;
        return res.status(400).json({ code: 'WRONG_CODE', message: left > 0 ? `That code is not right. ${left} tries left.` : 'Too many wrong tries. Ask for a new code.' });
      }
      const { rows: used } = await db.query('UPDATE contact_verifications SET used = TRUE WHERE id = $1 AND used = FALSE RETURNING id', [id]);
      if (!used[0]) return res.status(410).json({ code: 'CODE_EXPIRED', message: 'That code has expired. Ask for a new one.' });

      const { token, expires_at } = signToken(secret(), v.kind, v.contact);
      res.json({ token, expires_at, kind: v.kind, contact: v.contact });
    } catch (err) {
      console.error('verify check failed', (err as Error)?.name);
      res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong. Please try again.' });
    }
  });

  return router;
}
