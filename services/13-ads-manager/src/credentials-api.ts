// Bundle entry of the credentials Lambda: scripts/package-lambda.mjs builds src/credentials-api.ts into
// dist/credentials-api.js, so the handler is dist/credentials-api.handler (infra/terraform/ads-credentials-lambda.tf).
// API Gateway sends /ads/v1/credentials... here; every other /ads/v1 path goes to the web API (src/api.ts).
import { createApiHandler } from '@frys/lambda-http';

export const handler = createApiHandler(() => import('./credentials/main-app.js'), '/ads/v1');
