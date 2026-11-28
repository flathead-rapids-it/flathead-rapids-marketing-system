import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type InboundChannel = 'email' | 'sms';

const MIN_SECRET_LENGTH = 32;

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/**
 * Guards the machine-to-machine webhooks (email and SMS ingest).
 * Fails closed: if no secret is configured, every request is refused, so a
 * missing environment variable can never leave these routes open.
 */
export function requireWebhookSecret(getSecret: () => string | undefined = () => process.env.INGEST_WEBHOOK_SECRET) {
  return (req: Request, res: Response, next: NextFunction) => {
    const secret = getSecret();
    if (!secret || secret.length < MIN_SECRET_LENGTH) {
      console.error('INGEST_WEBHOOK_SECRET is missing or shorter than 32 characters; refusing webhook requests');
      return res.status(503).json({ code: 'WEBHOOK_DISABLED', message: 'Webhook ingest is not configured' });
    }

    const supplied = req.header('x-webhook-secret');
    // Hash both sides so the comparison takes the same time whatever the lengths are.
    if (typeof supplied !== 'string' || !timingSafeEqual(sha256(supplied), sha256(secret))) {
      return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid webhook secret' });
    }
    next();
  };
}

/** Where the email and SMS providers drop files in the quarantine bucket. */
export const INBOUND_PREFIX: Record<InboundChannel, string> = {
  email: 'inbound/email/',
  sms: 'inbound/sms/',
};

/**
 * A webhook caller names the S3 object to ingest. Only keys under that
 * channel's inbound prefix are allowed, so a caller cannot point us at other
 * data in the bucket (for example another upload, or a consent document).
 */
export function validateInboundKey(key: unknown, channel: InboundChannel): { ok: true } | { ok: false; reason: string } {
  if (typeof key !== 'string' || key.length === 0) return { ok: false, reason: 's3_key is required' };
  if (key.length > 1024) return { ok: false, reason: 's3_key is too long' };
  if (!key.startsWith(INBOUND_PREFIX[channel])) return { ok: false, reason: `s3_key must start with ${INBOUND_PREFIX[channel]}` };
  if (key.length === INBOUND_PREFIX[channel].length) return { ok: false, reason: 's3_key has no file name' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(key)) return { ok: false, reason: 's3_key has invalid characters' };
  if (key.split('/').some((part) => part === '..' || part === '.')) return { ok: false, reason: 's3_key has a path traversal segment' };
  if (key.includes('//')) return { ok: false, reason: 's3_key has an empty path segment' };
  return { ok: true };
}
