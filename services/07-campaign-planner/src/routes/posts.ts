import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response, Router } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { bad, h, instagramRatioProblem, notFound, UUID_RE, wrongState, type Deps } from './campaigns.js';
import { CHANNELS } from '../validate.js';
import { parseReelInput, REEL_HEIGHT, REEL_MAX_MS, REEL_MIN_MS, REEL_WIDTH } from '../reel.js';
import { MAX_POSTS_PER_CAMPAIGN, POST_COLS, POST_KINDS, POST_REEL_COLS, readPosts } from '../posts.js';

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
}

const postNotFound = (res: Response) => res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' });
const legacyPost = (res: Response) =>
  res.status(409).json({ code: 'LEGACY_POST', message: "This post is the campaign itself. Change it with the campaign's own routes (PATCH /campaigns/:id, /assets, /reel)" });

/** Routes for the posts of a campaign. The legacy post (id = campaign id) is read here and written by the old routes. */
export function registerPosts(router: Router, team: RequestHandler[], managers: RequestHandler[], { deps, load }: Helpers): void {
  const { db, studio } = deps;

  /** A draft campaign and an extra post of it, or an answer already sent. */
  async function draftPost(req: any, res: Response): Promise<{ c: any; post: any } | null> {
    const c = await load(req.params.id, req.user);
    if (!c) { notFound(res); return null; }
    if (!UUID_RE.test(req.params.postId)) { postNotFound(res); return null; }
    const post = (await db.query(`SELECT ${POST_COLS} FROM campaign_posts WHERE id = $1 AND campaign_id = $2`, [req.params.postId, c.id])).rows[0];
    if (req.params.postId === c.id) { legacyPost(res); return null; }
    if (!post) { postNotFound(res); return null; }
    if (c.status !== 'draft') { wrongState(res, c.status, 'posts can only change on a draft'); return null; }
    return { c, post };
  }

  router.get('/:id/posts', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    return res.json({ data: await readPosts(db, c) });
  }));

  router.get('/:id/posts/:postId', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    const [post] = UUID_RE.test(req.params.postId) ? await readPosts(db, c, { postId: req.params.postId.toLowerCase() }) : [];
    return post ? res.json(post) : postNotFound(res);
  }));

  router.post('/:id/posts', ...managers, h(async (req, res) => {
    const b = req.body ?? {};
    if (!POST_KINDS.includes(b.kind)) return bad(res, "kind must be 'image' or 'reel'");
    const channels = b.channels ?? [];
    if (!(Array.isArray(channels) && channels.every((x: unknown) => CHANNELS.includes(x as string)) && new Set(channels).size === channels.length)) return bad(res, 'channels must be facebook and/or instagram');
    if (b.caption !== undefined && (typeof b.caption !== 'string' || b.caption.length > 2200)) return bad(res, 'caption must be text of at most 2200 characters');
    if (b.paid !== undefined && typeof b.paid !== 'boolean') return bad(res, 'paid must be true or false');
    if (b.paid_budget !== undefined && b.paid_budget !== null && !(typeof b.paid_budget === 'number' && Number.isFinite(b.paid_budget) && b.paid_budget >= 0)) return bad(res, 'paid_budget must be a number or null');
    if (b.position !== undefined && !(Number.isInteger(b.position) && b.position >= 0 && b.position <= 1000)) return bad(res, 'position must be a whole number from 0 to 1000');
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'draft') return wrongState(res, c.status, 'posts can only change on a draft');
    const count = Number((await db.query('SELECT COUNT(*) AS n FROM campaign_posts WHERE campaign_id = $1', [c.id])).rows[0]?.n ?? 0);
    if (count >= MAX_POSTS_PER_CAMPAIGN) return res.status(409).json({ code: 'LIMIT', message: `A campaign holds at most ${MAX_POSTS_PER_CAMPAIGN} posts` });
    // The EXISTS guard keeps a campaign that was just submitted from gaining a post.
    const { rows } = await db.query(
      `INSERT INTO campaign_posts (id, campaign_id, kind, channels, caption, paid, paid_budget, position, state, composed_by, created_by)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, 'draft', 'human', $9 WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = $2 AND status = 'draft')
       RETURNING id`,
      [randomUUID(), c.id, b.kind, JSON.stringify(channels), b.caption ?? '', b.paid ?? false, b.paid_budget ?? null, b.position ?? count, req.user.oid]
    );
    if (!rows[0]) return wrongState(res, (await load(c.id, req.user))?.status ?? c.status, 'posts can only change on a draft');
    return res.status(201).json((await readPosts(db, c, { postId: rows[0].id }))[0]);
  }));

  router.patch('/:id/posts/:postId', ...managers, h(async (req, res) => {
    const b = req.body ?? {};
    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, v: unknown) => sets.push(`${col} = $${params.push(v) + 1}`);
    if (b.caption !== undefined) {
      if (typeof b.caption !== 'string' || b.caption.length > 2200) return bad(res, 'caption must be text of at most 2200 characters');
      set('caption', b.caption);
    }
    if (b.channels !== undefined) {
      if (!(Array.isArray(b.channels) && b.channels.every((x: unknown) => CHANNELS.includes(x as string)) && new Set(b.channels).size === b.channels.length)) return bad(res, 'channels must be facebook and/or instagram');
      set('channels', JSON.stringify(b.channels));
    }
    if (b.paid !== undefined) {
      if (typeof b.paid !== 'boolean') return bad(res, 'paid must be true or false');
      set('paid', b.paid);
    }
    if (b.paid_budget !== undefined) {
      if (b.paid_budget !== null && !(typeof b.paid_budget === 'number' && Number.isFinite(b.paid_budget) && b.paid_budget >= 0)) return bad(res, 'paid_budget must be a number or null');
      set('paid_budget', b.paid_budget);
    }
    if (b.position !== undefined) {
      if (!(Number.isInteger(b.position) && b.position >= 0 && b.position <= 1000)) return bad(res, 'position must be a whole number from 0 to 1000');
      set('position', b.position);
    }
    if (!sets.length) return bad(res, 'Nothing to update');
    const found = await draftPost(req, res);
    if (!found) return;
    // Instagram takes 4:5 to 1.91:1: adding it to a post that already has a photo checks the photo.
    if (Array.isArray(b.channels) && b.channels.includes('instagram') && found.post.kind === 'image') {
      const a = (await db.query('SELECT asset_variant_id FROM campaign_post_assets WHERE post_id = $1', [found.post.id])).rows[0];
      if (a) {
        const f = await studio.viewUrl(a.asset_variant_id, req.headers.authorization!);
        if (!f.ok) return res.status(f.kind === 'forbidden' ? 403 : f.kind === 'error' ? 502 : 422).json({ code: f.kind === 'forbidden' ? 'FORBIDDEN' : f.kind === 'error' ? 'STUDIO_ERROR' : 'IMAGE_UNAVAILABLE', message: `Cannot check image ${a.asset_variant_id} for Instagram: ${f.message}` });
        const problem = instagramRatioProblem(f.width, f.height);
        if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });
      }
    }
    const { rows } = await db.query(
      `UPDATE campaign_posts SET ${sets.join(', ')}, updated_at = NOW()
       WHERE id = $1 AND campaign_id = $${params.length + 2} AND EXISTS (SELECT 1 FROM campaigns WHERE id = $${params.length + 2} AND status = 'draft') RETURNING id`,
      [found.post.id, ...params, found.c.id]
    );
    if (!rows[0]) return wrongState(res, (await load(found.c.id, req.user))?.status ?? found.c.status, 'posts can only change on a draft');
    return res.json((await readPosts(db, found.c, { postId: found.post.id }))[0]);
  }));

  router.delete('/:id/posts/:postId', ...managers, h(async (req, res) => {
    const found = await draftPost(req, res);
    if (!found) return;
    await db.query('DELETE FROM campaign_post_assets WHERE post_id = $1', [found.post.id]);
    await db.query('DELETE FROM campaign_post_reels WHERE post_id = $1', [found.post.id]);
    await db.query('DELETE FROM campaign_posts WHERE id = $1 AND campaign_id = $2', [found.post.id, found.c.id]);
    return res.status(204).end();
  }));

  // ---- content of an extra post -----------------------------------------------------------

  // An image post holds exactly one photo (the Publisher posts one image per post).
  router.post('/:id/posts/:postId/assets', ...managers, h(async (req, res) => {
    const { asset_variant_id: variantId, caption } = req.body ?? {};
    if (typeof variantId !== 'string' || !UUID_RE.test(variantId)) return bad(res, 'asset_variant_id must be a UUID');
    if (caption !== undefined && (typeof caption !== 'string' || caption.length > 2200)) return bad(res, 'caption must be text of at most 2200 characters');
    const found = await draftPost(req, res);
    if (!found) return;
    if (found.post.kind !== 'image') return res.status(409).json({ code: 'INVALID_STATE', message: 'A reel post has a reel, not photos. Use PUT /campaigns/:id/posts/:postId/reel' });
    const have = (await db.query('SELECT asset_variant_id FROM campaign_post_assets WHERE post_id = $1', [found.post.id])).rows;
    if (have.length && !have.some((r) => r.asset_variant_id === variantId.toLowerCase())) {
      return res.status(409).json({ code: 'INVALID_STATE', message: 'An image post holds one photo. Remove it first' });
    }
    const f = await studio.viewUrl(variantId, req.headers.authorization!);
    if (!f.ok) {
      if (f.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: f.message });
      return f.kind === 'error' ? res.status(502).json({ code: 'STUDIO_ERROR', message: f.message }) : bad(res, f.kind === 'not_found' ? 'Variant does not exist' : 'Variant is not complete yet');
    }
    const problem = found.post.channels.includes('instagram') ? instagramRatioProblem(f.width, f.height) : undefined;
    if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });
    const { rows } = await db.query(
      `INSERT INTO campaign_post_assets (post_id, asset_variant_id, caption, channels, position, added_by)
       SELECT $1, $2, $3, '[]', 0, $4 WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = $5 AND status = 'draft')
       ON CONFLICT (post_id, asset_variant_id) DO UPDATE SET caption = EXCLUDED.caption
       RETURNING ${'post_id, asset_variant_id, caption, channels, position, overlay, added_by, added_at'}`,
      [found.post.id, variantId.toLowerCase(), caption ?? null, req.user.oid, found.c.id]
    );
    if (!rows[0]) return wrongState(res, (await load(found.c.id, req.user))?.status ?? found.c.status, 'posts can only change on a draft');
    return res.status(201).json(rows[0]);
  }));

  router.delete('/:id/posts/:postId/assets/:variantId', ...managers, h(async (req, res) => {
    const found = await draftPost(req, res);
    if (!found) return;
    const missing = () => res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not in post' });
    if (!UUID_RE.test(req.params.variantId)) return missing();
    const { rows } = await db.query('DELETE FROM campaign_post_assets WHERE post_id = $1 AND asset_variant_id = $2 RETURNING asset_variant_id', [found.post.id, req.params.variantId.toLowerCase()]);
    return rows[0] ? res.status(204).end() : missing();
  }));

  router.put('/:id/posts/:postId/reel', ...managers, h(async (req, res) => {
    const parsed = parseReelInput(req.body);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    const found = await draftPost(req, res);
    if (!found) return;
    if (found.post.kind !== 'reel') return res.status(409).json({ code: 'INVALID_STATE', message: "This post is not a reel post (kind must be 'reel')" });
    const f = await studio.reelViewUrl(v.render_id, req.headers.authorization!);
    if (!f.ok) {
      if (f.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: f.message });
      return f.kind === 'error' ? res.status(502).json({ code: 'STUDIO_ERROR', message: f.message }) : bad(res, f.kind === 'not_found' ? 'Reel does not exist' : 'Reel is not complete yet');
    }
    if (f.duration_ms !== undefined && (f.duration_ms < REEL_MIN_MS || f.duration_ms > REEL_MAX_MS)) {
      return res.status(422).json({ code: 'REEL_INVALID', message: `A Reel must be ${REEL_MIN_MS / 1000} to ${REEL_MAX_MS / 1000} seconds. This one is ${(f.duration_ms / 1000).toFixed(1)}.` });
    }
    if ((f.width !== undefined && f.width !== REEL_WIDTH) || (f.height !== undefined && f.height !== REEL_HEIGHT)) {
      return res.status(422).json({ code: 'REEL_INVALID', message: `A Reel must be ${REEL_WIDTH}x${REEL_HEIGHT}. This one is ${f.width}x${f.height}.` });
    }
    if (v.cover_ms !== null && f.duration_ms !== undefined && v.cover_ms > f.duration_ms) return bad(res, 'cover_ms is past the end of the reel');
    const { rows } = await db.query(
      `INSERT INTO campaign_post_reels (post_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
         audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
       WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = $13 AND status = 'draft')
       ON CONFLICT (post_id) DO UPDATE SET
         render_id = EXCLUDED.render_id, audio_id = EXCLUDED.audio_id, audio_title = EXCLUDED.audio_title,
         audio_artist = EXCLUDED.audio_artist, audio_duration_ms = EXCLUDED.audio_duration_ms,
         audio_volume = EXCLUDED.audio_volume, video_volume = EXCLUDED.video_volume, share_to_feed = EXCLUDED.share_to_feed,
         cover_ms = EXCLUDED.cover_ms, is_ai_generated = EXCLUDED.is_ai_generated, added_by = EXCLUDED.added_by, added_at = NOW()
       RETURNING ${POST_REEL_COLS}`,
      [found.post.id, v.render_id, v.audio_id, v.audio_title, v.audio_artist, v.audio_duration_ms, v.audio_volume, v.video_volume, v.share_to_feed, v.cover_ms, v.is_ai_generated, req.user.oid, found.c.id]
    );
    if (!rows[0]) return wrongState(res, (await load(found.c.id, req.user))?.status ?? found.c.status, 'posts can only change on a draft');
    return res.json(rows[0]);
  }));
}
