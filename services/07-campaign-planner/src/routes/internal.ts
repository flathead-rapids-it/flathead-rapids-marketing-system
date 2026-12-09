// Service-to-service routes. Today: the Publisher tells the Planner how a Reel ended.
// Mounted at /internal, NOT under /campaigns, and not behind requireAuth: a signed-in user has no
// business here. The only accepted caller holds a scheduler service token (mintServiceToken) for
// THIS campaign. Such a token is good for 5 minutes, so the Publisher mints a fresh one per call.
import { Router, type Request, type Response } from 'express';
import { verifyServiceToken } from '@frys/auth-middleware';
import type { Db } from '@frys/db';
import { markPostedIfAllDone } from '../fire.js';
import { markItemPostedIfAllDone } from '../objectives/item-fire.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = ['done', 'failed', 'unknown'];
/** The channel word for a Post now, which has no schedule row. */
export const POST_NOW = 'post_now';

export function createInternalRouter(deps: { db: Pick<Db, 'query'> }): Router {
  const { db } = deps;
  const router = Router();
  const log = (message: string, extra: Record<string, unknown>) => console.log(JSON.stringify({ message, via: 'scheduler', ...extra }));

  // body = { state: 'done' | 'failed' | 'unknown', result?: object }
  router.post('/schedules/:campaign/:channel/settle', async (req: Request, res: Response) => {
    try {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      const user = token ? verifyServiceToken(token) : null;
      if (!user) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
      const id = String(req.params.campaign).toLowerCase();
      if (user.campaignId !== id) return res.status(403).json({ code: 'FORBIDDEN', message: 'This token cannot do that' });
      const channel = req.params.channel;
      if (!UUID_RE.test(id) || !['facebook', 'instagram', POST_NOW].includes(channel)) {
        return res.status(404).json({ code: 'NOT_FOUND', message: 'No such schedule' });
      }
      const state = req.body?.state;
      const result = req.body?.result ?? {};
      if (!STATES.includes(state)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'state must be done, failed or unknown' });
      if (!result || typeof result !== 'object' || Array.isArray(result)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'result must be an object' });
      // reel_job stays on the stored result, so a later, better answer can still replace an unknown one.
      const stored = JSON.stringify({ ...result, reel_job: true });

      if (channel === POST_NOW) {
        // Only a Reel job that is still in flight (or went unknown) can be settled. Anything else is a repeat.
        const { rows } = await db.query(
          state === 'done'
            ? `UPDATE campaigns SET status = 'posted', publish_state = NULL, publish_result = $2::jsonb, posted_at = NOW(), updated_at = NOW()
               WHERE id = $1 AND status = 'approved' AND publish_state IN ('in_flight', 'unknown') AND publish_result->>'reel_job' = 'true' RETURNING id`
            : `UPDATE campaigns SET publish_state = $3, publish_result = $2::jsonb, updated_at = NOW()
               WHERE id = $1 AND status = 'approved' AND publish_state IN ('in_flight', 'unknown') AND publish_result->>'reel_job' = 'true' RETURNING id`,
          state === 'done' ? [id, stored] : [id, stored, state]
        );
        log('reel post now settled', { campaign: id, state, changed: rows.length > 0 });
        return res.json({ settled: rows.length > 0 });
      }

      // body.post_id names an extra post (its row is in campaign_post_schedules). No post_id: the campaign's own post.
      const postId = req.body?.post_id === undefined ? id : String(req.body.post_id).toLowerCase();
      if (!UUID_RE.test(postId)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'post_id must be a UUID' });
      const extra = postId !== id;
      const { rows } = await db.query(
        `UPDATE ${extra ? 'campaign_post_schedules' : 'campaign_schedules'} SET state = $3, reuse_key = $4, result = $5::jsonb, updated_at = NOW()
         WHERE ${extra ? 'post_id' : 'campaign_id'} = $1 AND channel = $2 AND state IN ('firing', 'unknown') AND dry_run = FALSE AND result->>'reel_job' = 'true'
         ${extra ? 'AND campaign_id = $6' : ''}
         RETURNING channel`,
        extra ? [postId, channel, state, state === 'unknown', stored, id] : [id, channel, state, state === 'unknown', stored]
      );
      if (rows.length && state === 'done') {
        const c = (await db.query('SELECT targets FROM campaigns WHERE id = $1', [id])).rows[0];
        await markPostedIfAllDone(db, id, (c?.targets ?? []) as string[]);
      }
      log('reel schedule settled', { campaign: id, channel, state, changed: rows.length > 0 });
      return res.json({ settled: rows.length > 0 });
    } catch (err) {
      console.error('campaign-planner error', { path: req.path, err: String((err as Error)?.message ?? err) });
      if (!res.headersSent) res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
    }
  });

  // The same for a media item of an objective. The token is for the OBJECTIVE; body.item_id names the item.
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
