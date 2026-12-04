// Read routes of design section 8 (overview, trend, breakdown, top, campaigns, objects, ...).
// M1 mounts this empty router so that M3 edits only src/routes/**, src/rollup/** and src/queries/**,
// never app.ts. The contract these routes must meet is openapi/openapi.yaml.
import express from 'express';
import type { AppDeps } from '../app.js';

export function createRoutes(_deps: AppDeps, _auth: { team: express.RequestHandler }): express.Router {
  return express.Router();
}
