// AWS Lambda entry for the HTTP API. API Gateway sends /guard/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./app.js'), '/guard/v1');
