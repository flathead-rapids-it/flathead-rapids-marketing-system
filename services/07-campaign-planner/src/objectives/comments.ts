// A comment on a post: one row in the history (action 'comment', the text in reason). No new table.
import { bad, h, itemNotFound, objNotFound, UUID_RE } from './common.js';
import type { Router } from 'express';
import type { Ctx } from './router.js';

export const MAX_COMMENT = 1000;

export function registerComments(router: Router, { deps, asManager, load }: Ctx): void {
  const { db } = deps;

  router.post('/:id/items/:itemId/comments', ...asManager, h(async (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_COMMENT) return bad(res, `text must be 1 to ${MAX_COMMENT} characters`);
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (!UUID_RE.test(req.params.itemId)) return itemNotFound(res);
    const itemId = req.params.itemId.toLowerCase();
    const item = (await db.query('SELECT id FROM media_items WHERE id = $1 AND objective_id = $2', [itemId, o.id])).rows[0];
    if (!item) return itemNotFound(res);
    const { rows } = await db.query(
      `INSERT INTO media_item_events (objective_id, item_id, action, actor, reason) VALUES ($1, $2, 'comment', $3, $4)
       RETURNING item_id, action, actor, reason, created_at`,
      [o.id, itemId, req.user.oid, text.trim()]
    );
    return res.status(201).json(rows[0]);
  }));
}
