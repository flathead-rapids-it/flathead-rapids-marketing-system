// The real app: real database, real fetch. Tests use createApp from app.ts with fakes.
import { createDb } from '@frys/db';
import { createApp } from './app.js';
import { collectorInvoker, lambdaInvoker, s3TrackStore, sqsQueue } from './aws.js';
import { createLinkHook } from './link-published.js';

export default createApp({
  // A function handles one request at a time, so it needs very few connections.
  db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
  fetch: globalThis.fetch,
  // Unset in an environment without Reels: Reel posts and beat analysis are then refused with NOT_CONFIGURED.
  queue: process.env.REEL_POLL_QUEUE_URL ? sqsQueue(process.env.REEL_POLL_QUEUE_URL) : undefined,
  analyzer: process.env.BEAT_FUNCTION_NAME ? lambdaInvoker(process.env.BEAT_FUNCTION_NAME) : undefined,
  onPublished: createLinkHook(process.env.ANALYTICS_COLLECTOR_FUNCTION_NAME ? collectorInvoker(process.env.ANALYTICS_COLLECTOR_FUNCTION_NAME) : undefined),
  tracks: process.env.AWS_S3_ASSETS_BUCKET ? s3TrackStore(process.env.AWS_S3_ASSETS_BUCKET) : undefined,
});
