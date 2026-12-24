// One line per route file. A2b adds accounts, plans, flags, spend and audit here.
import type express from 'express';
import type { AdapterRegistry } from '../adapters/index.js';
import { createGeoRouter, type GeoDeps } from './geo.js';

export interface RouteDeps extends GeoDeps { adapters: AdapterRegistry }

export function createRouters(deps: RouteDeps, auth: express.RequestHandler): express.Router[] {
  return [createGeoRouter(deps, auth)];
}
