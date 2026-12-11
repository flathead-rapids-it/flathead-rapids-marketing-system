// Read routes of design section 8. app.ts mounts this router, so the routes need no edit there.
// Every route needs a manager (or admin). Contract: openapi/openapi.yaml.
import express from 'express';
import type { AppDeps } from '../app.js';
import { HttpError } from './http.js';
import { objectRoutes } from './objects.js';
import { signupRoutes } from './signups.js';
import { reportRoutes } from './reports.js';
import { baselineRoutes } from './baselines.js';

export function createRoutes(deps: AppDeps, auth: { team: express.RequestHandler }): express.Router {
  const router = express.Router();
  // The paths below are the only ones this router answers; anything else falls through to a 404.
  const paths = ['/overview', '/trend', '/breakdown', '/top', '/reach', '/audience', '/campaigns/:id', '/objectives/:id', '/objectives/:id/items', '/objectives/:id/signups', '/objectives/:id/signups/:sid', '/best-times', '/baselines', '/freshness', '/objects/:id', '/objects/:id/series', '/objects/:id/curves', '/objects/:id/refresh', '/link'];
  router.use(paths, auth.team);
  router.use(reportRoutes(deps));
  router.use(objectRoutes(deps));
  router.use(signupRoutes(deps));
  router.use(baselineRoutes(deps));
  // 4xx answers from the routes. Anything else goes to the app's own handler, which hides the details.
  router.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ code: err.code, message: err.message });
    return next(err);
  });
  return router;
}
