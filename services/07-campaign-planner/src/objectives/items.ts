// Media items of an objective: create, edit, content (photo or reel). An item changes only while it is a draft.
import { randomUUID } from 'node:crypto';
import type { Response, Router } from 'express';
import { bad, conflict, fbRequired, h, instagramRatioProblem, itemNotFound, objNotFound, UUID_RE } from './common.js';
import { isLinkUrl, ITEM_KINDS, instagramWithoutFacebook, MAX_ITEMS_PER_OBJECTIVE, validChannels } from './validate.js';
import { ITEM_COLS, ITEM_REEL_COLS, readItems } from './item-store.js';
import { DEFAULT_VOLUME, parseReelInput, REEL_HEIGHT, REEL_MAX_MS, REEL_MIN_MS, REEL_WIDTH } from '../reel.js';
import type { Ctx } from './router.js';

const CLOSED = ['ended', 'archived'];

export function registerItems(router: Router, { deps, asTeam, asManager, load }: Ctx): void {
  const { db, studio } = deps;

  /** The objective and one of its items while the item is a draft, or an answer already sent. */
  async function draftItem(req: any, res: Response): Promise<{ o: any; item: any } | null> {
    const o = await load(req.params.id);
    if (!o) { objNotFound(res); return null; }
    if (!UUID_RE.test(req.params.itemId)) { itemNotFound(res); return null; }
    const item = (await db.query(`SELECT ${ITEM_COLS} FROM media_items WHERE id = $1 AND objective_id = $2`, [req.params.itemId.toLowerCase(), o.id])).rows[0];
    if (!item) { itemNotFound(res); return null; }
    if (item.state !== 'draft') { conflict(res, 'INVALID_STATE', `Post is ${item.state}; it can only change while it is a draft`); return null; }
    if (CLOSED.includes(o.status)) { conflict(res, 'INVALID_STATE', `Objective is ${o.status}`); return null; }
    return { o, item };
  }
  const stateConflict = async (res: Response, itemId: string) => {
    const now = (await db.query('SELECT state FROM media_items WHERE id = $1', [itemId])).rows[0];
    return conflict(res, 'INVALID_STATE', `Post is ${now?.state ?? 'missing'}; it can only change while it is a draft`);
  };

  router.get('/:id/items', ...asTeam, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    return res.json({ data: await readItems(db, o) });
  }));

  router.get('/:id/items/:itemId', ...asTeam, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    const [item] = UUID_RE.test(req.params.itemId) ? await readItems(db, o, req.params.itemId.toLowerCase()) : [];
    return item ? res.json(item) : itemNotFound(res);
  }));

  router.post('/:id/items', ...asManager, h(async (req, res) => {
    const b = req.body ?? {};
    if (!(ITEM_KINDS as readonly string[]).includes(b.kind)) return bad(res, "kind must be 'image' or 'reel'");
    const channels = b.channels ?? [];
    if (!validChannels(channels)) return bad(res, 'channels must be facebook and/or instagram');
    if (instagramWithoutFacebook(channels)) return fbRequired(res);
    if (b.caption !== undefined && (typeof b.caption !== 'string' || b.caption.length > 2200)) return bad(res, 'caption must be text of at most 2200 characters');
    if (b.link_url !== undefined && b.link_url !== null && !isLinkUrl(b.link_url)) return bad(res, 'link_url must be a web address (http or https)');
    if (b.paid !== undefined && b.paid !== false) return bad(res, 'Paid ads are not available yet');
    if (b.position !== undefined && !(Number.isInteger(b.position) && b.position >= 0 && b.position <= 1000)) return bad(res, 'position must be a whole number from 0 to 1000');
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (CLOSED.includes(o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${o.status}; it cannot get new posts`);
    const count = Number((await db.query('SELECT COUNT(*) AS n FROM media_items WHERE objective_id = $1', [o.id])).rows[0]?.n ?? 0);
    if (count >= MAX_ITEMS_PER_OBJECTIVE) return conflict(res, 'LIMIT', `An objective holds at most ${MAX_ITEMS_PER_OBJECTIVE} posts`);
    const { rows } = await db.query(
      `INSERT INTO media_items (id, objective_id, kind, channels, caption, link_url, position, state, composed_by, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', 'human', $8) RETURNING id`,
      [randomUUID(), o.id, b.kind, JSON.stringify(channels), b.caption ?? '', b.link_url ?? null, b.position ?? count, req.user.oid]
    );
    await ctxEvent(o.id, rows[0].id, 'created', req.user.oid);
    return res.status(201).json((await readItems(db, o, rows[0].id))[0]);
  }));
  const ctxEvent = (o: string, i: string, a: string, actor: string) =>
    db.query('INSERT INTO media_item_events (objective_id, item_id, action, actor) VALUES ($1, $2, $3, $4)', [o, i, a, actor]);

  router.patch('/:id/items/:itemId', ...asManager, h(async (req, res) => {
    const b = req.body ?? {};
    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, v: unknown) => sets.push(`${col} = $${params.push(v) + 1}`);
    if (b.caption !== undefined) {
      if (typeof b.caption !== 'string' || b.caption.length > 2200) return bad(res, 'caption must be text of at most 2200 characters');
      set('caption', b.caption);
    }
    if (b.channels !== undefined) {
      if (!validChannels(b.channels)) return bad(res, 'channels must be facebook and/or instagram');
      if (instagramWithoutFacebook(b.channels)) return fbRequired(res);
      set('channels', JSON.stringify(b.channels));
    }
    if (b.link_url !== undefined) {
      if (b.link_url !== null && !isLinkUrl(b.link_url)) return bad(res, 'link_url must be a web address (http or https) or null');
      set('link_url', b.link_url);
    }
    if (b.position !== undefined) {
      if (!(Number.isInteger(b.position) && b.position >= 0 && b.position <= 1000)) return bad(res, 'position must be a whole number from 0 to 1000');
      set('position', b.position);
    }
    // Optional: older portal builds send nothing and keep the last-write-wins behaviour.
    let expected: number | undefined;
    if (b.expected_updated_at !== undefined && b.expected_updated_at !== null) {
      expected = typeof b.expected_updated_at === 'string' ? Date.parse(b.expected_updated_at) : NaN;
      if (Number.isNaN(expected)) return bad(res, 'expected_updated_at must be a date and time');
    }
    if (!sets.length) return bad(res, 'Nothing to update');
    const found = await draftItem(req, res);
    if (!found) return;
    const stale = async () => conflict(res, 'STALE', 'Someone changed this post after you opened it', { current: (await readItems(db, found.o, found.item.id))[0] });
    if (expected !== undefined && new Date(found.item.updated_at).getTime() !== expected) return stale();
    // Instagram takes 4:5 to 1.91:1: adding it to a post that already has a photo checks the photo.
    if (Array.isArray(b.channels) && b.channels.includes('instagram') && found.item.kind === 'image') {
      const a = (await db.query('SELECT asset_variant_id FROM media_item_assets WHERE item_id = $1', [found.item.id])).rows[0];
      if (a) {
        const f = await studio.viewUrl(a.asset_variant_id, req.headers.authorization!);
        if (!f.ok) return res.status(f.kind === 'forbidden' ? 403 : f.kind === 'error' ? 502 : 422).json({ code: f.kind === 'forbidden' ? 'FORBIDDEN' : f.kind === 'error' ? 'STUDIO_ERROR' : 'IMAGE_UNAVAILABLE', message: `Cannot check image ${a.asset_variant_id} for Instagram: ${f.message}` });
        const problem = instagramRatioProblem(f.width, f.height);
        if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });
      }
    }
    // The version check is in the same statement, so two writers cannot both pass it. The column has microseconds, the client sees milliseconds.
    const versionCheck = expected === undefined ? '' : ` AND date_trunc('milliseconds', updated_at) = $${params.push(new Date(expected).toISOString()) + 1}::timestamptz`;
    const { rows } = await db.query(
      `UPDATE media_items SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND state = 'draft'${versionCheck} RETURNING id`,
      [found.item.id, ...params]
    );
    if (!rows[0]) {
      const now = (await db.query('SELECT state FROM media_items WHERE id = $1', [found.item.id])).rows[0];
      return now?.state === 'draft' && expected !== undefined ? stale() : stateConflict(res, found.item.id);
    }
    if (b.caption !== undefined && b.caption !== found.item.caption) {
      const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);
      await db.query('INSERT INTO media_item_events (objective_id, item_id, action, actor, reason) VALUES ($1, $2, $3, $4, $5)',
        [found.o.id, found.item.id, 'edited', req.user.oid, JSON.stringify({ caption: { from: clip(found.item.caption ?? ''), to: clip(b.caption) } })]);
    }
    return res.json((await readItems(db, found.o, found.item.id))[0]);
  }));

  router.delete('/:id/items/:itemId', ...asManager, h(async (req, res) => {
    const found = await draftItem(req, res);
    if (!found) return;
    await db.query('DELETE FROM media_item_assets WHERE item_id = $1', [found.item.id]);
    await db.query('DELETE FROM media_item_reels WHERE item_id = $1', [found.item.id]);
    await db.query(`DELETE FROM media_items WHERE id = $1 AND state = 'draft'`, [found.item.id]);
    await ctxEvent(found.o.id, found.item.id, 'deleted', req.user.oid);
    return res.status(204).end();
  }));

  // ---- content ----------------------------------------------------------------------------

  // An image post holds exactly one photo (the Publisher posts one image per post).
  router.post('/:id/items/:itemId/assets', ...asManager, h(async (req, res) => {
    const { asset_variant_id: variantId, caption } = req.body ?? {};
    if (typeof variantId !== 'string' || !UUID_RE.test(variantId)) return bad(res, 'asset_variant_id must be a UUID');
    if (caption !== undefined && (typeof caption !== 'string' || caption.length > 2200)) return bad(res, 'caption must be text of at most 2200 characters');
    const found = await draftItem(req, res);
    if (!found) return;
    if (found.item.kind !== 'image') return conflict(res, 'INVALID_STATE', 'A Reel has a reel, not photos. Use PUT /objectives/:id/items/:itemId/reel');
    const have = (await db.query('SELECT asset_variant_id FROM media_item_assets WHERE item_id = $1', [found.item.id])).rows;
    if (have.length && !have.some((r) => r.asset_variant_id === variantId.toLowerCase())) return conflict(res, 'INVALID_STATE', 'A photo post holds one photo. Remove it first');
    const f = await studio.viewUrl(variantId, req.headers.authorization!);
    if (!f.ok) {
      if (f.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: f.message });
      return f.kind === 'error' ? res.status(502).json({ code: 'STUDIO_ERROR', message: f.message }) : bad(res, f.kind === 'not_found' ? 'Variant does not exist' : 'Variant is not complete yet');
    }
    const problem = found.item.channels.includes('instagram') ? instagramRatioProblem(f.width, f.height) : undefined;
    if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });
    const { rows } = await db.query(
      `INSERT INTO media_item_assets (item_id, asset_variant_id, caption, position, added_by)
       SELECT $1, $2, $3, 0, $4 WHERE EXISTS (SELECT 1 FROM media_items WHERE id = $1 AND state = 'draft')
       ON CONFLICT (item_id, asset_variant_id) DO UPDATE SET caption = EXCLUDED.caption
       RETURNING item_id, asset_variant_id, caption, position, added_by, added_at`,
      [found.item.id, variantId.toLowerCase(), caption ?? null, req.user.oid]
    );
    if (!rows[0]) return stateConflict(res, found.item.id);
    return res.status(201).json(rows[0]);
  }));

  router.delete('/:id/items/:itemId/assets/:variantId', ...asManager, h(async (req, res) => {
    const found = await draftItem(req, res);
    if (!found) return;
    const missing = () => res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not in post' });
    if (!UUID_RE.test(req.params.variantId)) return missing();
    const { rows } = await db.query('DELETE FROM media_item_assets WHERE item_id = $1 AND asset_variant_id = $2 RETURNING asset_variant_id', [found.item.id, req.params.variantId.toLowerCase()]);
    return rows[0] ? res.status(204).end() : missing();
  }));

  // The Publisher reads the saved reel through GET /items/:itemId (it has the reel inside), so there is no separate GET.
  router.put('/:id/items/:itemId/reel', ...asManager, h(async (req, res) => {
    const parsed = parseReelInput(req.body);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    const found = await draftItem(req, res);
    if (!found) return;
    if (found.item.kind !== 'reel') return conflict(res, 'INVALID_STATE', "This post is not a Reel (kind must be 'reel')");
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
    // No track in the body: use the one the render was made with. A track in the body wins.
    if (v.audio_id === null && f.audio) {
      v.audio_id = f.audio.audio_id;
      v.audio_title = f.audio.audio_title;
      v.audio_artist = f.audio.audio_artist;
      v.audio_volume = DEFAULT_VOLUME;
      v.video_volume = DEFAULT_VOLUME;
    }
    const { rows } = await db.query(
      `INSERT INTO media_item_reels (item_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
         audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12 WHERE EXISTS (SELECT 1 FROM media_items WHERE id = $1 AND state = 'draft')
       ON CONFLICT (item_id) DO UPDATE SET
         render_id = EXCLUDED.render_id, audio_id = EXCLUDED.audio_id, audio_title = EXCLUDED.audio_title,
         audio_artist = EXCLUDED.audio_artist, audio_duration_ms = EXCLUDED.audio_duration_ms,
         audio_volume = EXCLUDED.audio_volume, video_volume = EXCLUDED.video_volume, share_to_feed = EXCLUDED.share_to_feed,
         cover_ms = EXCLUDED.cover_ms, is_ai_generated = EXCLUDED.is_ai_generated, added_by = EXCLUDED.added_by, added_at = NOW()
       RETURNING ${ITEM_REEL_COLS}`,
      [found.item.id, v.render_id, v.audio_id, v.audio_title, v.audio_artist, v.audio_duration_ms, v.audio_volume, v.video_volume, v.share_to_feed, v.cover_ms, v.is_ai_generated, req.user.oid]
    );
    if (!rows[0]) return stateConflict(res, found.item.id);
    return res.json(rows[0]);
  }));
}
