// The Express app, without a server. index.ts runs it locally; api.ts runs it on AWS Lambda.
import express from 'express';
import { db } from './db/client.js';
import { publisherClient, studioClient } from './clients.js';
import { createCampaignsRouter } from './routes/campaigns.js';
import { awsScheduler, schedulerConfigFromEnv } from './scheduler.js';
import { fireScheduledPost } from './fire.js';
import { createInternalRouter } from './routes/internal.js';
import { createObjectivesRouter } from './objectives/router.js';
import { fireItem } from './objectives/item-fire.js';
import { analyticsClient } from './objectives/analytics-client.js';

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'campaign-planner' }));

const studio = studioClient(process.env.STUDIO_API_URL);
const publisher = publisherClient(process.env.PUBLISHER_API_URL);
const schedulerConfig = schedulerConfigFromEnv();

app.use(
  '/campaigns',
  createCampaignsRouter({
    db,
    studio,
    publisher,
    authConfig: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! },
    scheduler: schedulerConfig ? awsScheduler(schedulerConfig) : undefined,
  })
);

app.use(
  '/objectives',
  createObjectivesRouter({
    db,
    studio,
    publisher,
    authConfig: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! },
    scheduler: schedulerConfig ? awsScheduler(schedulerConfig) : undefined,
    analytics: analyticsClient(process.env.ANALYTICS_API_URL),
  })
);

// The Publisher reports how a Reel ended. Auth is a scheduler service token, checked inside the router.
app.use('/internal', createInternalRouter({ db }));

/** Called by api.ts when EventBridge Scheduler fires. Reads the key at fire time, after secrets are loaded. */
export const fire = (event: { campaign_id?: unknown; channel?: unknown; post_id?: unknown; item_id?: unknown }, remainingMs?: () => number) => {
  const deps = { db, studio, publisher, serviceKey: process.env.SCHEDULER_SERVICE_KEY ?? '', scheduler: schedulerConfig ? awsScheduler(schedulerConfig) : undefined, remainingMs };
  // item_id: a media item of an objective. Otherwise the old campaign post, until the old routes are removed.
  return event.item_id !== undefined ? fireItem(deps, event) : fireScheduledPost(deps, event);
};

export default app;
