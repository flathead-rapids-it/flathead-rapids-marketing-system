// THE SEND GATE. sendViaSes() is the only function in this repo's mail service that may reach Amazon SES, and this is the
// only file that may import the SES client (test/generic/ses-import.test.ts fails the build otherwise).
// Every check that stops mail to a real person lives here, so no route, worker or script can skip one:
//
//   1. MAIL_SEND_MODE      off | dryrun | allowlist | live. Unset or unknown means off. live needs MAIL_LIVE_OK=1 too.
//   2. kill switch         one row in mail_send_control, read before EVERY message (a database error stops the message, never lets it by)
//   3. per-send pause      the send must be queued or sending (paused, canceled, failed and the rest are refused)
//   4. From address        must be in MAIL_FROM_ADDRESSES (IAM says the same; the code must too)
//   5. configuration set   MAIL_CONFIG_SET_MARKETING or MAIL_CONFIG_SET_GUARANTEED by the send type. IAM cannot force one.
//   6. allow-list          allowlist mode: only *@simulator.amazonses.com and MAIL_ALLOWED_RECIPIENTS (a comma list)
//   7. dryrun              everything above ran, SES is not called
//   8. rate limit          MAIL_SEND_RATE (settings.send_rate_per_sec, default 5) shared by the 2 worker slots
//
// It returns what happened ({outcome: 'sent' | 'dryrun' | 'blocked'}) and throws SesSendError when SES itself refused.
import { getStore, type Queryable } from './db.js';
import { getSetting } from './settings.js';
import { isKilled } from './send-control.js';

export type MailType = 'marketing' | 'guaranteed';
export type SendMode = 'off' | 'dryrun' | 'allowlist' | 'live';

/** What the gate hands to SES. Same shape as the test FakeSes, so the worker is tested against it unchanged. */
export interface SesRequest {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  configurationSet: string;
  tags?: Record<string, string>;
}
export interface SesLike {
  send(msg: SesRequest): Promise<{ messageId: string }>;
}

export interface OutMail {
  type: MailType;
  /** Plain address, must be in MAIL_FROM_ADDRESSES. */
  fromAddress: string;
  fromName: string;
  to: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  tags?: Record<string, string>;
  /** The send this message belongs to. Absent for a test send (it has no recipient row). */
  sendId?: string | null;
}

export type BlockReason =
  | 'mode_off' | 'live_not_ok' | 'kill_switch' | 'send_paused' | 'send_canceled'
  | 'from_not_allowed' | 'no_config_set' | 'not_allowlisted' | 'bad_message';

export type GateOutcome =
  | { outcome: 'sent'; messageId: string }
  | { outcome: 'dryrun' }
  | { outcome: 'blocked'; reason: BlockReason };

export type SesErrorKind = 'throttle' | 'rejected' | 'suspended' | 'ambiguous' | 'fatal';

/** SES said no (or we could not tell). `kind` decides what the worker does next. */
export class SesSendError extends Error {
  constructor(public kind: SesErrorKind, public original: unknown, message: string) {
    super(message);
  }
}

export function classifySesError(e: any): SesErrorKind {
  const name = String(e?.name ?? e?.Code ?? '');
  const status = Number(e?.$metadata?.httpStatusCode ?? 0);
  if (/^(Throttling|TooManyRequests|LimitExceeded)/.test(name) || status === 429) return 'throttle';
  if (/^(AccountSuspended|SendingPaused)/.test(name)) return 'suspended';
  if (name === 'MessageRejected') return 'rejected';
  // The request may have reached SES. Never resend on a guess.
  if (/^(Timeout|RequestTimeout|AbortError)/.test(name) || ['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(String(e?.code ?? ''))) return 'ambiguous';
  // A 5xx is SES telling us it did not take the message: safe to try again later.
  if (status >= 500) return 'throttle';
  return 'fatal';
}

// ---------------------------------------------------------------- settings read from the environment

/** The mode the gate works in. Anything unknown is off; live without MAIL_LIVE_OK=1 is off. */
export function sendMode(env: NodeJS.ProcessEnv = process.env): { mode: SendMode; reason?: BlockReason } {
  const raw = (env.MAIL_SEND_MODE ?? '').trim().toLowerCase();
  if (raw === 'dryrun' || raw === 'allowlist') return { mode: raw };
  if (raw === 'live') return env.MAIL_LIVE_OK === '1' ? { mode: 'live' } : { mode: 'off', reason: 'live_not_ok' };
  return { mode: 'off' };
}

const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export const fromAddresses = (env = process.env): string[] => list(env.MAIL_FROM_ADDRESSES);
export const configSetFor = (type: MailType, env = process.env): string =>
  ((type === 'marketing' ? env.MAIL_CONFIG_SET_MARKETING : env.MAIL_CONFIG_SET_GUARANTEED) ?? '').trim();

/** Allow-list: the SES mailbox simulator, plus the addresses in MAIL_ALLOWED_RECIPIENTS. */
export function isAllowListed(address: string, env = process.env): boolean {
  const a = address.trim().toLowerCase();
  if (/^[^@\s]+@simulator\.amazonses\.com$/.test(a)) return true;
  return list(env.MAIL_ALLOWED_RECIPIENTS).includes(a);
}

// ---------------------------------------------------------------- rate limit

/** Spaces calls at least 1000/rate ms apart. Time and sleep are injected so a test needs no real waiting. */
export class RateLimiter {
  private nextAt = 0;
  constructor(private clock: () => number = () => Date.now(), private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {}
  async take(ratePerSec: number): Promise<void> {
    const gap = 1000 / Math.max(ratePerSec, 0.1);
    const t = this.clock();
    const at = Math.max(t, this.nextAt);
    this.nextAt = at + gap;
    if (at > t) await this.sleep(at - t);
  }
}

/** The send queue lets 2 workers run at once and each has its own limiter, so each takes half of the rate. */
export const WORKER_SLOTS = 2;
const sharedLimiter = new RateLimiter();

// ---------------------------------------------------------------- the gate

export interface GateDeps {
  ses?: SesLike;
  limiter?: RateLimiter;
  env?: NodeJS.ProcessEnv;
  q?: Queryable;
  /** Give up on SES after this long and treat it as unknown (the mail may have left). Default 15 s. */
  timeoutMs?: number;
}

const HEADER_BAD = /[\r\n]/;

export async function sendViaSes(mail: OutMail, deps: GateDeps = {}): Promise<GateOutcome> {
  const env = deps.env ?? process.env;
  const q = deps.q ?? getStore();
  const blocked = (reason: BlockReason): GateOutcome => ({ outcome: 'blocked', reason });

  const { mode, reason } = sendMode(env);
  if (mode === 'off') return blocked(reason ?? 'mode_off');

  // A header with a line break would let a name or subject add headers (and recipients). Refuse before anything else.
  const headerValues = [mail.fromAddress, mail.fromName, mail.to, mail.replyTo ?? '', mail.subject, ...Object.entries(mail.headers ?? {}).flat()];
  if (headerValues.some((v) => HEADER_BAD.test(v)) || !/^[^@\s,;<>]+@[^@\s,;<>]+$/.test(mail.to)) return blocked('bad_message');

  if (await isKilled(q)) return blocked('kill_switch');

  if (mail.sendId) {
    const s = (await q.query('SELECT status FROM mail_sends WHERE id = $1', [mail.sendId])).rows[0];
    if (!s) return blocked('send_paused');
    if (s.status === 'canceled') return blocked('send_canceled');
    if (s.status !== 'queued' && s.status !== 'sending') return blocked('send_paused');
  }

  if (!fromAddresses(env).includes(mail.fromAddress.trim().toLowerCase())) return blocked('from_not_allowed');
  const configurationSet = configSetFor(mail.type, env);
  if (!configurationSet) return blocked('no_config_set');

  if (mode === 'allowlist' && !isAllowListed(mail.to, env)) return blocked('not_allowlisted');
  if (mode === 'dryrun') return { outcome: 'dryrun' };

  const rate = Number(await getSetting(q, 'send_rate_per_sec')) || 5;
  await (deps.limiter ?? sharedLimiter).take(rate / WORKER_SLOTS);
  // The kill switch may have been pulled while we waited for our turn. Look again: "the very next message is not sent".
  if (await isKilled(q)) return blocked('kill_switch');

  const ses = deps.ses ?? (await realSes(env));
  const req: SesRequest = {
    from: `${mail.fromName.replace(/["<>]/g, '')} <${mail.fromAddress}>`,
    to: [mail.to],
    replyTo: mail.replyTo ?? undefined,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    headers: mail.headers,
    configurationSet,
    tags: mail.tags,
  };
  try {
    const r = await withTimeout(ses.send(req), deps.timeoutMs ?? 15000);
    return { outcome: 'sent', messageId: r.messageId };
  } catch (e: any) {
    const kind = classifySesError(e);
    throw new SesSendError(kind, e, `${e?.name ?? 'Error'}: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('SES did not answer in time'), { name: 'TimeoutError' })), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------- the one real client

let real: SesLike | null = null;

async function realSes(env: NodeJS.ProcessEnv): Promise<SesLike> {
  if (real) return real;
  // Under jest a test must inject a FakeSes. The real client is never built there, whatever the environment says.
  if (process.env.JEST_WORKER_ID !== undefined) throw new Error('A test reached the real SES client: pass a FakeSes (setSendDeps)');
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  const client = new SESv2Client({ region: env.MAIL_SES_REGION || env.AWS_REGION });
  real = {
    send: async (m) => {
      const out = await client.send(new SendEmailCommand({
        FromEmailAddress: m.from,
        Destination: { ToAddresses: m.to },
        ReplyToAddresses: m.replyTo ? [m.replyTo] : undefined,
        ConfigurationSetName: m.configurationSet,
        EmailTags: Object.entries(m.tags ?? {}).map(([Name, Value]) => ({ Name, Value })),
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: 'UTF-8' },
            Body: { Html: { Data: m.html, Charset: 'UTF-8' }, Text: { Data: m.text, Charset: 'UTF-8' } },
            Headers: Object.entries(m.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
          },
        },
      }));
      return { messageId: out.MessageId ?? '' };
    },
  };
  return real;
}
