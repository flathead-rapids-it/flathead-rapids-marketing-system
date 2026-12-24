// One line per route file.
import type express from 'express';
import type { AdapterRegistry } from '../adapters/index.js';
import { createAdminRouter } from './admin.js';
import type { ApiDeps } from './common.js';
import { createCredentialsRouter, type CredentialsDeps } from './credentials.js';
import { createGeoRouter, type GeoDeps } from './geo.js';
import { createPlansRouter } from './plans.js';

export interface RouteDeps extends GeoDeps, ApiDeps, CredentialsDeps { adapters: AdapterRegistry }

export function createRouters(deps: RouteDeps, auth: express.RequestHandler): express.Router[] {
  return [createGeoRouter(deps, auth), createPlansRouter(deps, auth), createAdminRouter(deps, auth), createCredentialsRouter(deps, auth)];
}
