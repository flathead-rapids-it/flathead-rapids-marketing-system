// Reel plan routes. The engine is @frys/reel-plan: pure code, no AWS and no Meta call.
// The caller sends the beat grid in the request; a later item fills it from an audio_id.
import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { check, checkRequestSchema, plan, PlanInputError, validate } from '@frys/reel-plan';

export interface PlanDeps {
  auth: { tenantId: string; clientId: string };
}

export function createPlanRouter(d: PlanDeps): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');

  const run = (fn: (body: any) => unknown) => (req: Request, res: Response) => {
    try {
      res.json(fn(req.body));
    } catch (err) {
      if (err instanceof PlanInputError) return res.status(400).json({ code: 'INVALID_INPUT', message: err.message, problems: err.problems });
      console.error('plan error', { path: req.path, err: String(err) });
      res.status(500).json({ code: 'INTERNAL', message: 'Could not plan the Reel.' });
    }
  };

  router.post('/reels/plan', team, run((body) => plan(body)));
  router.post('/reels/plan/check', team, run((body) => {
    const problems = validate(checkRequestSchema, body);
    if (problems.length) throw new PlanInputError(problems);
    return check(body.request, body.plan);
  }));
  return router;
}
