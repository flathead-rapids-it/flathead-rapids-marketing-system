// AWS Lambda entry for the Reel poller. SQS (batch size 1) sends { post_id }.
// Secrets (META_SYSTEM_USER_TOKEN) come from SECRET_ARNS, same as the HTTP function.
import { createDb } from '@frys/db';
import { loadSecrets } from '@frys/lambda-http';
import { createGraph } from './graph.js';
import { sqsQueue } from './aws.js';
import { createSettleHook } from './reel-settle.js';
import { handleReelPoll, type PollerDeps } from './reel-poller.js';

let deps: Promise<PollerDeps> | undefined;

function init(): Promise<PollerDeps> {
  deps ??= (async () => {
    await loadSecrets();
    const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' });
    return {
      db,
      queue: sqsQueue(process.env.REEL_POLL_QUEUE_URL!),
      graph: () => {
        const token = process.env.META_SYSTEM_USER_TOKEN;
        const pageId = process.env.META_PAGE_ID ?? '';
        const igUserId = process.env.META_IG_USER_ID ?? '';
        if (!token || !pageId || !igUserId) return null;
        return createGraph({ fetch: globalThis.fetch, systemToken: token, version: process.env.META_GRAPH_VERSION || 'v23.0', pageId, igUserId });
      },
      // Tells the Planner when a Reel ends. Needs PLANNER_API_URL and SCHEDULER_SERVICE_KEY (both already set by Terraform).
      onSettled: createSettleHook(process.env),
    };
  })();
  return deps;
}

export const handler = async (event: { Records?: { body: string }[] }) => handleReelPoll(await init(), event);
