// AWS Lambda entry for the HTTP API. API Gateway sends /ads/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./main-app.js'), '/ads/v1');
