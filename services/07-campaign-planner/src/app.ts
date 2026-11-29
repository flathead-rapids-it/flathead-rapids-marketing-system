// The Express app, without a server. index.ts runs it locally; api.ts runs it on AWS Lambda.
import express from 'express';
import { db } from './db/client.js';
import { publisherClient, studioClient } from './clients.js';
import { createCampaignsRouter } from './routes/campaigns.js';

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'campaign-planner' }));

app.use(
  '/campaigns',
  createCampaignsRouter({
    db,
    studio: studioClient(process.env.STUDIO_API_URL),
    publisher: publisherClient(process.env.PUBLISHER_API_URL),
    authConfig: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! },
  })
);

export default app;
