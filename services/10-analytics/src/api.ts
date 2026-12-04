// AWS Lambda entry for the HTTP API. API Gateway sends /analytics/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./main-app.js'), '/analytics/v1');
