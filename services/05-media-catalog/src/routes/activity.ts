// GET /assets/:id/activity — what changed on one photo, newest first (Library DAM, design 3.9).
// Read only. The rows are written by src/activity.ts. actor_oid is not returned, only the name stored at write time.
// Paging: ?limit=20 (max 50) and ?cursor= from the last page. Uses the index (asset_id, created_at, id).
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { TEAM, UUID_RE, authConfig } from '../shared.js';

export const activityRouter = Router({ mergeParams: true });

const TIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const encode = (t: string, id: string) => Buffer.from(JSON.stringify({ t, id })).toString('base64url');
function decode(raw: string): { t: string; id: string } | null {
  try {
    const o = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return typeof o?.t === 'string' && TIME_RE.test(o.t) && typeof o.id === 'string' && UUID_RE.test(o.id) ? { t: o.t, id: o.id } : null;
  } catch {
    return null;
  }
}

activityRouter.get('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const take = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 50);
  const params: unknown[] = [req.params.id];
  let after = '';
  if (req.query.cursor !== undefined) {
    const c = decode(String(req.query.cursor));
    if (!c) return res.status(400).json({ code: 'BAD_REQUEST', message: 'cursor is not valid' });
    params.push(c.t, c.id);
    after = ' AND (created_at, id) < ($2::timestamptz, $3::uuid)';
  }
  params.push(take + 1);
  const { rows } = await db.query(
    `SELECT id, actor_name, action, diff, created_at, created_at::text AS cursor_ts FROM asset_activity WHERE asset_id = $1${after} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params
  );
  const page = rows.slice(0, take);
  const last = page[page.length - 1];
  res.json({
    data: page.map(({ cursor_ts, ...r }) => r),
    next_cursor: rows.length > take && last ? encode(last.cursor_ts, last.id) : null,
  });
});
