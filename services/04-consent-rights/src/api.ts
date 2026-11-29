// AWS Lambda entry for the HTTP API. API Gateway sends /consent/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./app.js'), '/consent/v1');
