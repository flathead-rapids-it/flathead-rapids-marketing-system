// AWS Lambda entry for the HTTP API. API Gateway sends /ingest/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./app.js'), '/ingest/v1');
