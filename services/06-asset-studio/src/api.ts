// AWS Lambda entry. API Gateway sends /studio/v1/<path>; EventBridge sends catalog events.
import { createApiHandler } from '@frys/lambda-http';

const web = createApiHandler(() => import('./app.js'), '/studio/v1');

export const handler = async (event: any, context: any) => {
  if (event && event['detail-type']) {
    const { handleCatalogCreated, handleCatalogPurged } = await import('./events.js');
    const { autoDeps } = await import('./app.js');
    return event['detail-type'] === 'catalog.asset.purged' ? handleCatalogPurged(autoDeps, event) : handleCatalogCreated(autoDeps, event);
  }
  return web(event, context);
};
