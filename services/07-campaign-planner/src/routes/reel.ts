import type { RequestHandler, Router } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { bad, h, notFound, wrongState, type Deps } from './campaigns.js';
import { mirrorLegacyPost } from '../posts.js';
import { isReel, parseReelInput, REEL_COLS, REEL_HEIGHT, REEL_MAX_MS, REEL_MIN_MS, REEL_WIDTH } from '../reel.js';

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
}

export function registerReel(router: Router, team: RequestHandler[], managers: RequestHandler[], { deps, load }: Helpers): void {
  const { db, studio } = deps;

  // The reel of a reel campaign. The Publisher reads this to check what it is asked to post is what was approved.
  router.get('/:id/reel', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    const { rows } = await db.query(`SELECT ${REEL_COLS} FROM campaign_reels WHERE campaign_id = $1`, [c.id]);
    return rows[0] ? res.json(rows[0]) : res.status(404).json({ code: 'NOT_FOUND', message: 'Campaign has no reel' });
  }));

  // Save (replace) the reel. Draft reel campaigns only. The render must be finished, 3 to 90 s, 1080x1920.
  router.put('/:id/reel', ...managers, h(async (req, res) => {
    const parsed = parseReelInput(req.body);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'draft') return wrongState(res, c.status, 'the reel can only change on a draft');
    if (!isReel(c)) return res.status(409).json({ code: 'INVALID_STATE', message: "This campaign is not a reel campaign (post_kind must be 'reel')" });

    const found = await studio.reelViewUrl(v.render_id, req.headers.authorization!);
    if (!found.ok) {
      if (found.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: found.message });
      return found.kind === 'error'
        ? res.status(502).json({ code: 'STUDIO_ERROR', message: found.message })
        : bad(res, found.kind === 'not_found' ? 'Reel does not exist' : 'Reel is not complete yet');
    }
    // A size or length Studio did not send is let through, as for images.
    if (found.duration_ms !== undefined && (found.duration_ms < REEL_MIN_MS || found.duration_ms > REEL_MAX_MS)) {
      return res.status(422).json({ code: 'REEL_INVALID', message: `A Reel must be ${REEL_MIN_MS / 1000} to ${REEL_MAX_MS / 1000} seconds. This one is ${(found.duration_ms / 1000).toFixed(1)}.` });
    }
    if ((found.width !== undefined && found.width !== REEL_WIDTH) || (found.height !== undefined && found.height !== REEL_HEIGHT)) {
      return res.status(422).json({ code: 'REEL_INVALID', message: `A Reel must be ${REEL_WIDTH}x${REEL_HEIGHT}. This one is ${found.width}x${found.height}.` });
    }
    if (v.cover_ms !== null && found.duration_ms !== undefined && v.cover_ms > found.duration_ms) {
      return bad(res, 'cover_ms is past the end of the reel');
    }

    // The EXISTS guard keeps a campaign that was just submitted from changing.
    const { rows } = await db.query(
      `INSERT INTO campaign_reels (campaign_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
         audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
       WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = $1 AND status = 'draft' AND post_kind = 'reel')
       ON CONFLICT (campaign_id) DO UPDATE SET
         render_id = EXCLUDED.render_id, audio_id = EXCLUDED.audio_id, audio_title = EXCLUDED.audio_title,
         audio_artist = EXCLUDED.audio_artist, audio_duration_ms = EXCLUDED.audio_duration_ms,
         audio_volume = EXCLUDED.audio_volume, video_volume = EXCLUDED.video_volume, share_to_feed = EXCLUDED.share_to_feed,
         cover_ms = EXCLUDED.cover_ms, is_ai_generated = EXCLUDED.is_ai_generated, added_by = EXCLUDED.added_by, added_at = NOW()
       RETURNING ${REEL_COLS}`,
      [c.id, v.render_id, v.audio_id, v.audio_title, v.audio_artist, v.audio_duration_ms, v.audio_volume, v.video_volume, v.share_to_feed, v.cover_ms, v.is_ai_generated, req.user.oid]
    );
    if (!rows[0]) return wrongState(res, (await load(c.id, req.user))?.status ?? c.status, 'the reel can only change on a draft');
    await mirrorLegacyPost(db, c.id);
    return res.json(rows[0]);
  }));
}
