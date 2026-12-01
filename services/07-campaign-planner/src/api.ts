// AWS Lambda entry. API Gateway sends /campaigns/v1/<path>. EventBridge Scheduler sends a plain
// { source: 'frys.scheduled-post', campaign_id, channel } event when a scheduled post is due.
import { createApiHandler, loadSecrets } from '@frys/lambda-http';
import { FIRE_SOURCE } from './scheduler.js';

const web = createApiHandler(() => import('./app.js'), '/campaigns/v1');

export const handler = async (event: any, context: any) => {
  if (event?.source !== FIRE_SOURCE) return web(event, context);
  // Secrets go on process.env before the app loads, as for a web request.
  await loadSecrets();
  const { fire } = await import('./app.js');
  return fire(event, () => context.getRemainingTimeInMillis());
};
