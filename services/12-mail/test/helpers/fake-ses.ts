// A fake SES client for the send worker tests (M7a and later). M2a sends no email and never imports this.
// It records every call, can fail on demand, and refuses any recipient that is not on a fake domain, so a test
// can never reach a real address even by mistake.
//
//   const ses = new FakeSes();
//   ses.mode = 'throttle';            // next calls throw Throttling (see MODES)
//   ses.failNext('MessageRejected');  // one failure, then back to 'ok'
//   await ses.send({ to: ['joey.doe@example.com'], subject: 'Hi', ... });
//   ses.sent                          // [{ messageId, to, subject, headers, ... }]
//
// Shape note: this mirrors what our code passes to SES (SendEmail with raw headers), not the AWS SDK classes, so the
// worker takes a small `SesLike` interface and the real SDK sits behind one adapter (lib/ses.ts in M7a).
import { assertFakeAddress } from './fixtures';

export type SesMode = 'ok' | 'throttle' | 'rejected' | 'suspended' | 'hang' | 'crash_after_send';
export const MODES: SesMode[] = ['ok', 'throttle', 'rejected', 'suspended', 'hang', 'crash_after_send'];

export interface SesMessage {
  from?: string;
  to: string[];
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  configurationSet?: string;
  tags?: Record<string, string>;
}

export interface SentMail extends SesMessage {
  messageId: string;
  at: number;
}

export interface SesLike {
  send(msg: SesMessage): Promise<{ messageId: string }>;
}

const ERRORS: Record<string, string> = {
  throttle: 'ThrottlingException',
  rejected: 'MessageRejected',
  suspended: 'AccountSuspendedException',
};

export class FakeSes implements SesLike {
  mode: SesMode = 'ok';
  sent: SentMail[] = [];
  /** Every call, including the ones that failed. */
  calls: SesMessage[] = [];
  private queue: SesMode[] = [];
  private n = 0;
  constructor(private clock: () => number = () => Date.now()) {}

  /** The next call fails with this mode, then the mode goes back to what it was. */
  failNext(mode: Exclude<SesMode, 'ok'> | 'ThrottlingException' | 'MessageRejected' | 'AccountSuspendedException', times = 1): void {
    const m = ({ ThrottlingException: 'throttle', MessageRejected: 'rejected', AccountSuspendedException: 'suspended' } as Record<string, SesMode>)[mode] ?? (mode as SesMode);
    for (let i = 0; i < times; i++) this.queue.push(m);
  }

  async send(msg: SesMessage): Promise<{ messageId: string }> {
    this.calls.push(msg);
    for (const addr of msg.to) assertFakeAddress(addr);
    const mode = this.queue.shift() ?? this.mode;
    if (mode === 'hang') return new Promise(() => {});
    if (mode in ERRORS) throw Object.assign(new Error(ERRORS[mode]), { name: ERRORS[mode], $metadata: { httpStatusCode: mode === 'throttle' ? 400 : 400 } });
    const messageId = `fake-ses-${String(++this.n).padStart(6, '0')}`;
    this.sent.push({ ...msg, messageId, at: this.clock() });
    // The mail left, but the caller never hears: the "crash before the DB update" case.
    if (mode === 'crash_after_send') throw Object.assign(new Error('connection reset'), { name: 'TimeoutError' });
    return { messageId };
  }

  reset(): void {
    this.mode = 'ok';
    this.sent = [];
    this.calls = [];
    this.queue = [];
  }
}

/** Fails the test when any mail went to a real-looking address. FakeSes already throws; this is for tests of other fakes. */
export function assertNoRealAddress(sent: { to: string[] }[]): void {
  for (const m of sent) for (const a of m.to) assertFakeAddress(a);
}
