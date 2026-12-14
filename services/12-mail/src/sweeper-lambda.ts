// AWS Lambda entry for the sweeper (EventBridge Scheduler, rate(5 minutes), input {"action":"sweep"}). Flat file in src/ (M1).
// It holds no secrets and never calls SES: it starts due scheduled sends, marks stuck rows unknown, and re-queues rows that lost their message.
import { getStore } from './lib/db.js';
import { sweep } from './lib/sweep.js';

/** The Lambda timeout is 60 s (M1). Freezing a big audience stops at 40 s and the next run goes on. */
const BUDGET_MS = 40_000;

export const handler = async (event: { action?: string } = {}): Promise<unknown> => {
  if (event?.action !== 'sweep') { console.error('mail sweeper: ignored an event without action "sweep"'); return { ignored: true }; }
  const r = await sweep(getStore(), { deadline: Date.now() + BUDGET_MS });
  console.log('mail sweeper', JSON.stringify({ started: r.started.length, waiting: r.waiting.length, returned: r.returned.map((x) => x.why), deferred: r.deferred.length, unknown: r.unknown, requeued: r.requeued, closed: r.closed }));
  return r;
};
