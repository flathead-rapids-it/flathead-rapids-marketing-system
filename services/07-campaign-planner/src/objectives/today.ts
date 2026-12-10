// Read-only lists for the Today page, the calendar and the approval queue. Each route is one SQL statement:
// never readItems, which loops per item. Every answer carries an ETag, and an unchanged list answers 304.
// Registered before `/:id`, so `today`, `calendar` and `items` are not read as an objective id.
import { createHash } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { bad, h, UUID_RE } from './common.js';
import type { Ctx } from './router.js';

export const MAX_RANGE_DAYS = 62;
export const MAX_CALENDAR_ROWS = 1000;
export const MAX_TODAY_ROWS = 500;
const DAY_MS = 86_400_000;

/** JSON with an ETag. A request whose If-None-Match matches gets 304 and no body. */
function sendTagged(req: Request, res: Response, body: Record<string, unknown>) {
  const version = createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  const tag = `"${version}"`;
  res.set('Cache-Control', 'private, no-cache');
  res.set('ETag', tag);
  const sent = String(req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (sent.includes(tag)) return res.status(304).end();
  return res.json({ ...body, version });
}

/** An optional objective_id query value: undefined when absent, null when it is not a UUID. */
const objectiveParam = (v: unknown): string | undefined | null =>
  v === undefined ? undefined : typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null;

/** True when the post on this channel was deleted on Facebook or Instagram and no live post of it remains. */
export const REMOTE_DELETED_SQL = `(EXISTS (SELECT 1 FROM published_posts p WHERE p.post_id = s.item_id AND p.channel = s.channel AND p.status = 'deleted')
         AND NOT EXISTS (SELECT 1 FROM published_posts p WHERE p.post_id = s.item_id AND p.channel = s.channel AND p.status IN ('published', 'pending')))`;

// One row per item and channel with what the page needs, so it makes no call per row.
const SCHEDULE_SELECT = `SELECT s.item_id, s.channel, s.objective_id, o.name AS objective_name, o.status AS objective_status,
         i.kind, LEFT(i.caption, 120) AS caption_start, i.state AS item_state,
         (SELECT a.asset_variant_id FROM media_item_assets a WHERE a.item_id = i.id ORDER BY a.position, a.added_at LIMIT 1) AS photo_variant_id,
         s.scheduled_at, s.state, s.dry_run, s.fired_at, s.result, s.updated_at,
         ${REMOTE_DELETED_SQL} AS remote_deleted
    FROM media_item_schedules s
    JOIN media_items i ON i.id = s.item_id
    JOIN objectives o ON o.id = s.objective_id`;

export function registerToday(router: Router, { deps, asTeam }: Ctx): void {
  const { db } = deps;

  // Rows due from 24 h ago to 48 h ahead, plus every failed, unknown or held row, plus the pending count.
  // The outer SELECT joins one row to the list, so an empty list still returns the count.
  router.get('/today', ...asTeam, h(async (req, res) => {
    const objective = objectiveParam(req.query.objective_id);
    if (objective === null) return bad(res, 'objective_id must be an id');
    const params: unknown[] = [];
    const scope = objective ? ` AND s.objective_id = $${params.push(objective)}` : '';
    const pendingScope = objective ? ` AND objective_id = $${params.length}` : '';
    const { rows } = await db.query(
      `SELECT one.pending_count, r.*
         FROM (SELECT (SELECT COUNT(*) FROM media_items WHERE state = 'pending_approval'${pendingScope}) AS pending_count) one
         LEFT JOIN (
           ${SCHEDULE_SELECT}
           WHERE (s.scheduled_at BETWEEN NOW() - INTERVAL '24 hours' AND NOW() + INTERVAL '48 hours' OR s.state IN ('failed', 'unknown') OR s.result->>'held' = 'true')
             AND (s.state <> 'cancelled' OR s.result->>'held' = 'true')
             AND i.state <> 'removed' AND NOT ${REMOTE_DELETED_SQL}${scope}
           ORDER BY s.scheduled_at, s.item_id, s.channel
           LIMIT ${MAX_TODAY_ROWS + 1}
         ) r ON TRUE
        ORDER BY r.scheduled_at, r.item_id, r.channel`,
      params
    );
    const pending = Number(rows[0]?.pending_count ?? 0);
    const all = rows.filter((r) => r.item_id).map(({ pending_count, ...r }) => r);
    const truncated = all.length > MAX_TODAY_ROWS;
    const list = all.slice(0, MAX_TODAY_ROWS);
    const held = (r: any) => r.state === 'cancelled';
    return sendTagged(req, res, {
      needs_you: list.filter((r) => held(r) || r.state === 'failed' || r.state === 'unknown').map((r) => ({ ...r, held: held(r) })),
      next_up: list.filter((r) => r.state === 'scheduled' || r.state === 'firing'),
      just_posted: list.filter((r) => r.state === 'done').reverse(),
      pending_count: pending,
      truncated,
    });
  }));

  // Schedule rows in a range, at most 62 days. from is included, to is not.
  router.get('/calendar', ...asTeam, h(async (req, res) => {
    const from = Date.parse(String(req.query.from ?? ''));
    const to = Date.parse(String(req.query.to ?? ''));
    if (Number.isNaN(from) || Number.isNaN(to)) return bad(res, 'from and to must be dates');
    if (to <= from) return bad(res, 'to must be after from');
    if (to - from > MAX_RANGE_DAYS * DAY_MS) return bad(res, `The range is at most ${MAX_RANGE_DAYS} days`);
    const objective = objectiveParam(req.query.objective_id);
    if (objective === null) return bad(res, 'objective_id must be an id');
    const params: unknown[] = [new Date(from).toISOString(), new Date(to).toISOString()];
    const scope = objective ? ` AND s.objective_id = $${params.push(objective)}` : '';
    const { rows } = await db.query(
      `${SCHEDULE_SELECT}
        WHERE s.scheduled_at >= $1 AND s.scheduled_at < $2 AND s.state <> 'cancelled' AND i.state <> 'removed'${scope}
        ORDER BY s.scheduled_at, s.item_id, s.channel LIMIT ${MAX_CALENDAR_ROWS + 1}`,
      params
    );
    return sendTagged(req, res, { data: rows.slice(0, MAX_CALENDAR_ROWS), truncated: rows.length > MAX_CALENDAR_ROWS });
  }));

  // The approval queue: posts waiting for an admin, newest first, across objectives. Read only.
  router.get('/items', ...asTeam, h(async (req, res) => {
    if (req.query.state !== 'pending_approval') return bad(res, "state must be 'pending_approval'");
    const lim = Number(req.query.limit ?? '50');
    const off = Number(req.query.offset ?? '0');
    if (!Number.isInteger(lim) || lim < 1 || !Number.isInteger(off) || off < 0) return bad(res, 'limit and offset must be whole numbers');
    const objective = objectiveParam(req.query.objective_id);
    if (objective === null) return bad(res, 'objective_id must be an id');
    const params: unknown[] = [];
    const scope = objective ? ` AND i.objective_id = $${params.push(objective)}` : '';
    const { rows } = await db.query(
      `SELECT i.id AS item_id, i.objective_id, o.name AS objective_name, i.kind, i.channels, LEFT(i.caption, 120) AS caption_start,
              i.created_by AS submitter, i.updated_at AS waiting_since,
              (SELECT a.asset_variant_id FROM media_item_assets a WHERE a.item_id = i.id ORDER BY a.position, a.added_at LIMIT 1) AS photo_variant_id,
              (SELECT MIN(s.scheduled_at) FROM media_item_schedules s WHERE s.item_id = i.id AND s.state = 'scheduled') AS planned_at,
              COUNT(*) OVER () AS total
         FROM media_items i JOIN objectives o ON o.id = i.objective_id
        WHERE i.state = 'pending_approval'${scope}
        ORDER BY i.updated_at DESC, i.id LIMIT $${params.push(Math.min(lim, 100))} OFFSET $${params.push(off)}`,
      params
    );
    return sendTagged(req, res, { data: rows.map(({ total, ...r }) => ({ ...r, channels: Array.isArray(r.channels) ? r.channels : [] })), total: Number(rows[0]?.total ?? 0) });
  }));
}
