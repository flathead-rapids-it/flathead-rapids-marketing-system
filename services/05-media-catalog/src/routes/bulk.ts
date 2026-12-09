// POST /assets/bulk — one action on up to 100 photos (Library DAM, design 3.7).
// Each photo succeeds or fails on its own. Every changed photo gets one asset_activity row whose diff
// holds the old values, and the answer carries ready-made Undo requests built from them.
// Budget: 100 photos x (tag links + 1 activity row) stays far below the DSQL limit of 3,000 rows per transaction.
// shortcut: hide writes the audit row in `events` but sends no EventBridge event (nothing listens to
// catalog.asset.deleted today). Add the event here if a consumer appears.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { actorOf, logActivity } from '../activity.js';
import { InvalidTagError, changeAssetTags, normalizeTagList, resolveTags, type Tag } from '../tags.js';
import { FLAGS, UUID_RE, authConfig, blockedAssetIds } from '../shared.js';

export const MAX_BULK = 100;
const ACTIONS = ['add_tags', 'remove_tags', 'set_rating', 'set_flag', 'hide'] as const;
type Action = (typeof ACTIONS)[number];

export const bulkRouter = Router();

interface Failed {
  id: string;
  code: string;
}
type UndoBody = { action: Action; tags?: string[]; rating?: number; flag?: string | null };

bulkRouter.post('/', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const body = req.body ?? {};
  const bad = (message: string, code = 'BAD_REQUEST') => res.status(400).json({ code, message });

  const action = body.action as Action;
  if (!ACTIONS.includes(action)) return bad(`action must be one of ${ACTIONS.join(', ')}`);
  if (!Array.isArray(body.ids) || body.ids.length === 0) return bad('ids must be a list of photo ids');
  if (body.ids.length > MAX_BULK) return bad(`At most ${MAX_BULK} photos per request`, 'TOO_MANY');
  if (!body.ids.every((id: unknown) => typeof id === 'string' && UUID_RE.test(id))) return bad('ids must be photo ids');
  const ids: string[] = [...new Set<string>(body.ids.map((id: string) => id.toLowerCase()))];

  let tagNames: ReturnType<typeof normalizeTagList> = [];
  if (action === 'add_tags' || action === 'remove_tags') {
    try {
      tagNames = normalizeTagList(body.tags);
    } catch (err) {
      if (err instanceof InvalidTagError) return bad(err.message);
      throw err;
    }
    if (!tagNames.length) return bad('tags cannot be empty');
  }
  if (action === 'set_rating' && !(Number.isInteger(body.rating) && body.rating >= 0 && body.rating <= 5)) return bad('rating must be a whole number from 0 to 5');
  if (action === 'set_flag' && !(body.flag === null || FLAGS.includes(body.flag))) return bad('flag must be pick, reject or null');

  const actor = actorOf(req);
  const { rows } = await db.query(
    `SELECT id, tags, rating, flag FROM media_assets WHERE status = 'active' AND id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`,
    ids
  );
  const byId = new Map<string, any>(rows.map((r) => [String(r.id), r]));
  const ok: string[] = [];
  const failed: Failed[] = [];
  const undo = new Map<string, { body: UndoBody; ids: string[] }>();
  const addUndo = (id: string, b: UndoBody) => {
    const key = JSON.stringify(b);
    const u = undo.get(key) ?? { body: b, ids: [] };
    u.ids.push(id);
    undo.set(key, u);
  };

  const present = ids.filter((id) => byId.has(id));
  for (const id of ids) if (!byId.has(id)) failed.push({ id, code: 'NOT_FOUND' });

  if (action === 'hide') {
    const blocked = await blockedAssetIds(present);
    const hide = present.filter((id) => !blocked.has(id));
    for (const id of present) if (blocked.has(id)) failed.push({ id, code: 'ASSET_IN_USE' });
    if (hide.length) {
      const { rows: done } = await db.query(
        `UPDATE media_assets SET status = 'deleted', updated_at = NOW() WHERE status = 'active' AND id IN (${hide.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        hide
      );
      const hidden = done.map((r) => String(r.id));
      for (const id of hide) if (!hidden.includes(id)) failed.push({ id, code: 'NOT_FOUND' });
      if (hidden.length) {
        const params: unknown[] = [];
        const values = hidden.map((id) => {
          params.push(JSON.stringify({ asset_id: id, by: actor.oid, bulk: true }));
          return `('catalog.asset.deleted', 'api', $${params.length}::jsonb)`;
        });
        await db.query(`INSERT INTO events (event_type, source, payload) VALUES ${values.join(', ')}`, params);
        try {
          await logActivity(actor, hidden.map((id) => ({ assetId: id, action: 'hidden' as const, diff: { from_status: 'active', bulk: true } })));
          ok.push(...hidden);
        } catch (err) {
          console.error('bulk hide: activity log failed', { err: String(err) });
          failed.push(...hidden.map((id) => ({ id, code: 'ACTIVITY_FAILED' })));
        }
      }
    }
    return res.json({ ok, failed, undo: [] });
  }

  // Tags are found or made once for the whole request, not once per photo.
  let tags: Tag[] = [];
  if (action === 'add_tags') tags = await resolveTags(tagNames, { actor: actor.oid });
  if (action === 'remove_tags') tags = await resolveTags(tagNames, { create: false });

  for (const id of present) {
    const row = byId.get(id);
    try {
      let undoBody: UndoBody | null = null;
      let entry: { action: 'tag_added' | 'tag_removed' | 'rating' | 'flag'; diff: Record<string, unknown> } | null = null;
      if (action === 'add_tags' || action === 'remove_tags') {
        const r = await changeAssetTags(id, action === 'add_tags' ? { add: tags } : { remove: tags }, { source: 'manual', actor: actor.oid, jsonTags: row.tags });
        const names = action === 'add_tags' ? r.added : r.removed;
        if (names.length) {
          entry = { action: action === 'add_tags' ? 'tag_added' : 'tag_removed', diff: { tags: names, bulk: true } };
          undoBody = { action: action === 'add_tags' ? 'remove_tags' : 'add_tags', tags: names };
        }
      } else if (action === 'set_rating') {
        const from = row.rating ?? 0;
        if (from !== body.rating) {
          await db.query('UPDATE media_assets SET rating = $1, updated_at = NOW() WHERE id = $2', [body.rating, id]);
          entry = { action: 'rating', diff: { from, to: body.rating, bulk: true } };
          undoBody = { action: 'set_rating', rating: from };
        }
      } else {
        const from = row.flag ?? null;
        if (from !== body.flag) {
          await db.query('UPDATE media_assets SET flag = $1, updated_at = NOW() WHERE id = $2', [body.flag, id]);
          entry = { action: 'flag', diff: { from, to: body.flag, bulk: true } };
          undoBody = { action: 'set_flag', flag: from };
        }
      }
      if (entry) await logActivity(actor, [{ assetId: id, ...entry }]);
      if (undoBody) addUndo(id, undoBody);
      ok.push(id);
    } catch (err) {
      console.error('bulk: one photo failed', { id, action, err: String(err) });
      // The change may be applied but not logged; the code says which step failed.
      failed.push({ id, code: 'ERROR' });
    }
  }

  res.json({ ok, failed, undo: [...undo.values()].map((u) => ({ ...u.body, ids: u.ids })) });
});
