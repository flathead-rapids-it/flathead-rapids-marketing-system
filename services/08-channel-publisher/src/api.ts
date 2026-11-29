// AWS Lambda entry for the HTTP API. API Gateway sends /publisher/v1/<path>.
// Secrets (META_SYSTEM_USER_TOKEN) are loaded from SECRET_ARNS before the app is imported.
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./main-app.js'), '/publisher/v1');
