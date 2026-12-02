// The real app: real database, real fetch. Tests use createApp from app.ts with fakes.
import { createDb } from '@frys/db';
import { createApp } from './app.js';
import { lambdaInvoker, sqsQueue } from './aws.js';

export default createApp({
  // A function handles one request at a time, so it needs very few connections.
  db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
  fetch: globalThis.fetch,
  // Unset in an environment without Reels: Reel posts and beat analysis are then refused with NOT_CONFIGURED.
  queue: process.env.REEL_QUEUE_URL ? sqsQueue(process.env.REEL_QUEUE_URL) : undefined,
  analyzer: process.env.BEAT_ANALYZER_FUNCTION ? lambdaInvoker(process.env.BEAT_ANALYZER_FUNCTION) : undefined,
});
