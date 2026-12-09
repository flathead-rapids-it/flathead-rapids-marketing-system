// Service-to-service routes. Today: the Publisher tells the Planner how a Reel ended.
// Mounted at /internal, NOT under /campaigns, and not behind requireAuth: a signed-in user has no
// business here. The only accepted caller holds a scheduler service token (mintServiceToken) for
// THIS campaign. Such a token is good for 5 minutes, so the Publisher mints a fresh one per call.
import { Router, type Request, type Response } from 'express';
import { verifyServiceToken } from '@frys/auth-middleware';
import type { Db } from '@frys/db';
import { markItemPostedIfAllDone } from '../objectives/item-fire.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = ['done', 'failed', 'unknown'];

export function createInternalRouter(deps: { db: Pick<Db, 'query'> }): Router {
  const { db } = deps;
  const router = Router();
  const log = (message: string, extra: Record<string, unknown>) => console.log(JSON.stringify({ message, via: 'scheduler', ...extra }));

  // A Reel of a media item ended. The token is for the OBJECTIVE; body.item_id names the item.
  // body = { item_id, state: 'done' | 'failed' | 'unknown', result?: object }
  router.post('/items/:objective/:channel/settle', async (req: Request, res: Response) => {
    try {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      const user = token ? verifyServiceToken(token) : null;
      if (!user) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
      const objectiveId = String(req.params.objective).toLowerCase();
      if (user.campaignId !== objectiveId) return res.status(403).json({ code: 'FORBIDDEN', message: 'This token cannot do that' });
      const channel = req.params.channel;
      const itemId = String(req.body?.item_id ?? '').toLowerCase();
      if (!UUID_RE.test(objectiveId) || !UUID_RE.test(itemId) || !['facebook', 'instagram'].includes(channel)) {
        return res.status(404).json({ code: 'NOT_FOUND', message: 'No such schedule' });
      }
      const state = req.body?.state;
      const result = req.body?.result ?? {};
      if (!STATES.includes(state)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'state must be done, failed or unknown' });
      if (!result || typeof result !== 'object' || Array.isArray(result)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'result must be an object' });
      const stored = JSON.stringify({ ...result, reel_job: true });
      const { rows } = await db.query(
        `UPDATE media_item_schedules SET state = $3, reuse_key = $4, result = $5::jsonb, updated_at = NOW()
         WHERE item_id = $1 AND channel = $2 AND objective_id = $6 AND state IN ('firing', 'unknown') AND dry_run = FALSE AND result->>'reel_job' = 'true'
         RETURNING channel`,
        [itemId, channel, state, state === 'unknown', stored, objectiveId]
      );
      if (rows.length && state === 'done') await markItemPostedIfAllDone(db, itemId);
      log('reel item schedule settled', { objective: objectiveId, item: itemId, channel, state, changed: rows.length > 0 });
      return res.json({ settled: rows.length > 0 });
    } catch (err) {
      console.error('campaign-planner error', { path: req.path, err: String((err as Error)?.message ?? err) });
      if (!res.headersSent) res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
    }
  });

  return router;
}
