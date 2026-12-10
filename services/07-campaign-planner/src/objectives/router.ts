// /objectives: an Objective with its KPIs and its media items. Contract: openapi/objectives.yaml.
// Roles: volunteers, managers and admins read. marketing_manager and admin write. Only an admin approves or rejects an item.
import { Router, type NextFunction, type Request, type RequestHandler } from 'express';
import { requireAuth, type AuthUser } from '@frys/auth-middleware';
import { bad, h, isAdmin, isManager, objNotFound, conflict, UUID_RE, type ObjDeps } from './common.js';
import { MAX_KPIS, parseKpi, parseObjective, sourceFor } from './validate.js';
import { TEMPLATES, type KpiDraft } from './templates.js';
import { registerItems } from './items.js';
import { registerComments } from './comments.js';
import { registerApproval } from './approval.js';
import { registerItemSchedule } from './item-schedule.js';
import { registerScorecard } from './scorecard.js';
import { registerToday } from './today.js';

export const OBJ_COLS = `id, name, objective_type, goal_statement, start_date::text AS start_date, end_date::text AS end_date,
  status, budget_total::float8 AS budget_total, created_by, created_at, updated_at`;
export const KPI_COLS = `id, objective_id, metric, label, source, target_value::float8 AS target_value, target_by::text AS target_by,
  period, is_primary, position, created_at, updated_at`;

export interface Ctx {
  deps: ObjDeps;
  asTeam: RequestHandler[];
  asManager: RequestHandler[];
  asAdmin: RequestHandler[];
  load: (id: string) => Promise<any | null>;
  event: (objectiveId: string, itemId: string | null, action: string, actor: string, reason?: string) => Promise<unknown>;
}

const TRANSITIONS: Record<string, string[]> = {
  draft: ['active', 'archived'],
  active: ['paused', 'ended'],
  paused: ['active', 'ended'],
  ended: ['archived'],
  archived: [],
};

export function createObjectivesRouter(deps: ObjDeps): Router {
  const { db, authConfig } = deps;
  const router = Router();

  // A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx before auth.
  router.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));

  const auth = requireAuth(authConfig);
  const role = (ok: (u: AuthUser) => boolean) => (req: Request, res: any, next: NextFunction) => {
    const user = (req as any).user as AuthUser | undefined;
    return user && ok(user) ? next() : res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
  };
  const asTeam = [auth, role((u) => u.roles.some((r) => ['volunteer', 'marketing_manager', 'admin'].includes(r)))];
  const asManager = [auth, role(isManager)];
  const asAdmin = [auth, role(isAdmin)];

  const load = async (id: string) => {
    if (!UUID_RE.test(id)) return null;
    return (await db.query(`SELECT ${OBJ_COLS} FROM objectives WHERE id = $1`, [id])).rows[0] ?? null;
  };
  const event = (objectiveId: string, itemId: string | null, action: string, actor: string, reason?: string) =>
    db.query('INSERT INTO media_item_events (objective_id, item_id, action, actor, reason) VALUES ($1, $2, $3, $4, $5)', [objectiveId, itemId, action, actor, reason ?? null]);
  const ctx: Ctx = { deps, asTeam, asManager, asAdmin, load, event };

  const kpisOf = async (id: string) => (await db.query(`SELECT ${KPI_COLS} FROM objective_kpis WHERE objective_id = $1 ORDER BY position, created_at`, [id])).rows;

  /** KPIs: at most one primary. Setting a primary clears the others. */
  const makePrimary = (objectiveId: string, kpiId: string) =>
    db.query('UPDATE objective_kpis SET is_primary = (id = $2), updated_at = NOW() WHERE objective_id = $1 AND (is_primary = TRUE OR id = $2)', [objectiveId, kpiId]);

  async function insertKpi(objectiveId: string, k: Record<string, any>, position: number) {
    const { rows } = await db.query(
      `INSERT INTO objective_kpis (objective_id, metric, label, source, target_value, target_by, period, is_primary, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, $8) RETURNING id`,
      [objectiveId, k.metric, k.label ?? k.metric, sourceFor(k.metric), k.target_value ?? null, k.target_by ?? null, k.period ?? 'objective', position]
    );
    if (k.is_primary) await makePrimary(objectiveId, rows[0].id);
    return rows[0].id as string;
  }

  router.get('/templates', ...asTeam, (_req, res) => res.json({ data: TEMPLATES }));
  // Before '/:id', so 'today', 'calendar' and 'items' are not read as an objective id.
  registerToday(router, ctx);

  // ---- objectives -------------------------------------------------------------------------

  router.post('/', ...asManager, h(async (req, res) => {
    const parsed = parseObjective(req.body, false);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    if (v.status !== undefined && v.status !== 'draft') return bad(res, 'A new objective starts as a draft');
    // KPIs: the body's own list, else the template's defaults, else none.
    let drafts: Record<string, any>[] = [];
    if (req.body.kpis !== undefined) {
      if (!Array.isArray(req.body.kpis) || req.body.kpis.length > MAX_KPIS) return bad(res, `kpis must be a list of at most ${MAX_KPIS}`);
      for (const k of req.body.kpis) {
        const p = parseKpi(k, false);
        if ('error' in p) return bad(res, p.error);
        drafts.push({ ...p.values });
      }
    } else if (req.body.template !== undefined) {
      const t = TEMPLATES.find((x) => x.key === req.body.template);
      if (!t) return bad(res, 'template is not valid');
      drafts = t.kpis.map((k: KpiDraft) => ({ ...k }));
    }
    const { rows } = await db.query(
      `INSERT INTO objectives (name, objective_type, goal_statement, start_date, end_date, budget_total, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${OBJ_COLS}`,
      [v.name, v.objective_type, v.goal_statement, v.start_date, v.end_date ?? null, v.budget_total ?? null, req.user.oid]
    );
    const o = rows[0];
    for (const [i, k] of drafts.entries()) await insertKpi(o.id, k, i);
    await event(o.id, null, 'created', req.user.oid);
    return res.status(201).json({ ...o, kpis: await kpisOf(o.id) });
  }));

  router.get('/', ...asTeam, h(async (req, res) => {
    const { status, objective_type: type, limit = '20', offset = '0' } = req.query as Record<string, string>;
    const lim = Number(limit);
    const off = Number(offset);
    if (!Number.isInteger(lim) || lim < 1 || !Number.isInteger(off) || off < 0) return bad(res, 'limit and offset must be whole numbers');
    const params: unknown[] = [];
    let where = 'WHERE TRUE';
    if (status !== undefined) {
      if (!Object.keys(TRANSITIONS).includes(status)) return bad(res, 'status is not valid');
      where += ` AND status = $${params.push(status)}`;
    }
    if (type !== undefined) where += ` AND objective_type = $${params.push(type)}`;
    const total = await db.query(`SELECT COUNT(*) AS total FROM objectives ${where}`, params);
    const { rows } = await db.query(
      `SELECT ${OBJ_COLS},
              (SELECT COUNT(*) FROM media_items m WHERE m.objective_id = objectives.id AND m.state <> 'removed') AS item_count,
              (SELECT COUNT(*) FROM media_items m WHERE m.objective_id = objectives.id AND m.state = 'pending_approval') AS pending_count,
              (SELECT COUNT(*) FROM media_items m WHERE m.objective_id = objectives.id AND m.state = 'rejected') AS rejected_count,
              (SELECT COUNT(*) FROM media_items m WHERE m.objective_id = objectives.id AND m.state = 'draft'
                  AND (TRIM(m.caption) = '' OR m.channels = '[]'::jsonb
                       OR (m.kind = 'reel' AND NOT EXISTS (SELECT 1 FROM media_item_reels r WHERE r.item_id = m.id))
                       OR (m.kind <> 'reel' AND NOT EXISTS (SELECT 1 FROM media_item_assets a WHERE a.item_id = m.id)))) AS incomplete_count,
              (SELECT MIN(s.scheduled_at) FROM media_item_schedules s WHERE s.objective_id = objectives.id AND s.state = 'scheduled' AND s.scheduled_at > NOW()) AS next_at,
              (SELECT label FROM objective_kpis k WHERE k.objective_id = objectives.id ORDER BY is_primary DESC, position LIMIT 1) AS primary_kpi
         FROM objectives ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, Math.min(lim, 100), off]
    );
    return res.json({ data: rows.map((r) => ({ ...r, item_count: Number(r.item_count), pending_count: Number(r.pending_count), rejected_count: Number(r.rejected_count), incomplete_count: Number(r.incomplete_count) })), total: Number(total.rows[0]?.total ?? 0) });
  }));

  router.get('/:id', ...asTeam, h(async (req, res) => {
    const o = await load(req.params.id);
    return o ? res.json({ ...o, kpis: await kpisOf(o.id) }) : objNotFound(res);
  }));

  router.patch('/:id', ...asManager, h(async (req, res) => {
    const parsed = parseObjective(req.body, true);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    if (!Object.keys(v).length) return bad(res, 'Nothing to update');
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (v.status !== undefined && v.status !== o.status && !TRANSITIONS[o.status].includes(v.status)) {
      return conflict(res, 'INVALID_STATE', `An objective that is ${o.status} cannot become ${v.status}`);
    }
    if (['ended', 'archived'].includes(o.status) && (Object.keys(v).some((k) => k !== 'status'))) return conflict(res, 'INVALID_STATE', `Objective is ${o.status}; it can no longer be edited`);
    const start = (v.start_date ?? o.start_date) as string;
    const end = (v.end_date !== undefined ? v.end_date : o.end_date) as string | null;
    if (end && end < start) return bad(res, 'end_date must not be before start_date');
    const cols = Object.keys(v);
    const { rows } = await db.query(
      `UPDATE objectives SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${OBJ_COLS}`,
      [o.id, ...Object.values(v)]
    );
    if (v.status && v.status !== o.status) {
      await event(o.id, null, `status:${v.status}`, req.user.oid);
      // Ending blocks new items and cancels every schedule that has not fired. A channel that is firing finishes.
      if (v.status === 'ended') {
        const cancelled = await db.query(
          `UPDATE media_item_schedules SET state = 'cancelled', updated_at = NOW() WHERE objective_id = $1 AND state IN ('scheduled', 'failed') RETURNING item_id, channel`,
          [o.id]
        );
        for (const r of cancelled.rows) await deps.scheduler?.remove(o.id, r.channel, r.item_id).catch(() => undefined);
      }
    }
    return res.json({ ...rows[0], kpis: await kpisOf(o.id) });
  }));

  // A draft objective with no items. Anything else is ended or archived instead.
  router.delete('/:id', ...asManager, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (o.status !== 'draft') return conflict(res, 'INVALID_STATE', `Objective is ${o.status}; only a draft can be deleted`);
    const items = Number((await db.query('SELECT COUNT(*) AS n FROM media_items WHERE objective_id = $1', [o.id])).rows[0].n);
    if (items) return conflict(res, 'INVALID_STATE', 'Delete or move the posts first');
    await db.query('DELETE FROM objective_kpis WHERE objective_id = $1', [o.id]);
    await db.query('DELETE FROM objectives WHERE id = $1', [o.id]);
    return res.status(204).end();
  }));

  // ---- KPIs -------------------------------------------------------------------------------

  router.post('/:id/kpis', ...asManager, h(async (req, res) => {
    const p = parseKpi(req.body, false);
    if ('error' in p) return bad(res, p.error);
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (['ended', 'archived'].includes(o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${o.status}`);
    const n = Number((await db.query('SELECT COUNT(*) AS n FROM objective_kpis WHERE objective_id = $1', [o.id])).rows[0].n);
    if (n >= MAX_KPIS) return conflict(res, 'LIMIT', `An objective holds at most ${MAX_KPIS} KPIs`);
    const id = await insertKpi(o.id, p.values, n);
    return res.status(201).json((await db.query(`SELECT ${KPI_COLS} FROM objective_kpis WHERE id = $1`, [id])).rows[0]);
  }));

  const kpiNotFound = (res: any) => res.status(404).json({ code: 'NOT_FOUND', message: 'KPI not found' });

  router.patch('/:id/kpis/:kpiId', ...asManager, h(async (req, res) => {
    const p = parseKpi(req.body, true);
    if ('error' in p) return bad(res, p.error);
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (!UUID_RE.test(req.params.kpiId)) return kpiNotFound(res);
    const { is_primary: primary, ...rest } = p.values;
    const cols = Object.keys(rest);
    if (!cols.length && primary === undefined) return bad(res, 'Nothing to update');
    if (cols.length) {
      const { rows } = await db.query(
        `UPDATE objective_kpis SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE id = $1 AND objective_id = $2 RETURNING id`,
        [req.params.kpiId, o.id, ...Object.values(rest)]
      );
      if (!rows[0]) return kpiNotFound(res);
    }
    if (primary === true) await makePrimary(o.id, req.params.kpiId);
    if (primary === false) await db.query('UPDATE objective_kpis SET is_primary = FALSE, updated_at = NOW() WHERE id = $1 AND objective_id = $2', [req.params.kpiId, o.id]);
    const row = (await db.query(`SELECT ${KPI_COLS} FROM objective_kpis WHERE id = $1 AND objective_id = $2`, [req.params.kpiId, o.id])).rows[0];
    return row ? res.json(row) : kpiNotFound(res);
  }));

  router.delete('/:id/kpis/:kpiId', ...asManager, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    if (!UUID_RE.test(req.params.kpiId)) return kpiNotFound(res);
    const { rows } = await db.query('DELETE FROM objective_kpis WHERE id = $1 AND objective_id = $2 RETURNING id', [req.params.kpiId, o.id]);
    return rows[0] ? res.status(204).end() : kpiNotFound(res);
  }));

  // ---- history ----------------------------------------------------------------------------

  router.get('/:id/history', ...asTeam, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    const { rows } = await db.query(
      // A post deleted on Facebook or Instagram is recorded by the Publisher, so it is read from there as 'post_deleted'.
      `SELECT item_id, action, actor, reason, created_at FROM (
         SELECT item_id, action, actor, reason, created_at FROM media_item_events WHERE objective_id = $1
         UNION ALL
         SELECT post_id, 'post_deleted', NULL::uuid, channel, updated_at FROM published_posts WHERE campaign_id = $1 AND status = 'deleted' AND post_id IS NOT NULL
       ) e ORDER BY created_at, action`,
      [o.id]
    );
    return res.json({ data: rows });
  }));

  registerScorecard(router, ctx);
  registerItems(router, ctx);
  registerComments(router, ctx);
  registerApproval(router, ctx);
  registerItemSchedule(router, ctx);

  return router;
}
