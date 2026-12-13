// AWS Lambda entry for the HTTP API. API Gateway sends /mail/v1/<path>.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./app.js'), '/mail/v1');
