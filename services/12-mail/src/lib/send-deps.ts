// What the routes and the worker share for talking to the outside: the SES client, the rate limiter and the queue.
// Production leaves all of it unset (the gate builds the real client, the queue reads MAIL_SEND_QUEUE_URL).
// Tests call setSendDeps({ ses: new FakeSes(), limiter: noLimit }).
import type { RateLimiter, SesLike } from './ses.js';

export interface SendDeps { ses?: SesLike; limiter?: RateLimiter; timeoutMs?: number }

let deps: SendDeps = {};
export const sendDeps = (): SendDeps => deps;
export const setSendDeps = (d: SendDeps) => { deps = d; };
