// One line per route file. /credentials* is NOT here: it runs in its own Lambda (src/credentials/app.ts), so this API has no secret access.
import type express from 'express';
import type { AdapterRegistry } from '../adapters/index.js';
import { createAdminRouter } from './admin.js';
import type { ApiDeps } from './common.js';
import { createGeoRouter, type GeoDeps } from './geo.js';
import { createPlansRouter } from './plans.js';

export interface RouteDeps extends GeoDeps, ApiDeps { adapters: AdapterRegistry }

export function createRouters(deps: RouteDeps, auth: express.RequestHandler): express.Router[] {
  return [createGeoRouter(deps, auth), createPlansRouter(deps, auth), createAdminRouter(deps, auth)];
}
