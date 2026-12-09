// Signups of an objective, as counts and a source tag only. No names, emails or ages are accepted or stored.
// Manual entry first: a person types "12 signups on this day". A connector can write the same rows later with another
// source and an external_ref (UNIQUE (source, external_ref) then makes a repeat add nothing).
import express from 'express';
import type { AppDeps } from '../app.js';
import { loadCampaign, loadSignupTotals } from '../queries/index.js';
import { isDay, todayDenver, addDays } from '../rollup/dates.js';
import { ah, bad, cacheable, HttpError, isUuid, qrange, uuidParam } from './http.js';

export const MAX_QUANTITY = 100_000;
const UTM_KEYS = ['utm_source', 'utm_campaign', 'utm_content'] as const;

/** Only the three known tracking words, short text. Anything else in the body is dropped, never stored. */
export function cleanUtm(x: unknown): Record<string, string> | null {
  if (x === undefined || x === null) return null;
  if (typeof x !== 'object' || Array.isArray(x)) throw bad('utm must be an object');
  const out: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = (x as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > 100) throw bad(`${k} must be text of at most 100 characters`);
    out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function signupRoutes(deps: AppDeps): express.Router {
  const r = express.Router();
  const db = deps.db;

  const objective = async (id: string) => {
    const o = await loadCampaign(db, id);
    if (!o) throw new HttpError(404, 'NOT_FOUND', 'Objective not found');
    return o;
  };

  r.post('/objectives/:id/signups', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const b = req.body ?? {};
    const quantity = b.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) throw bad(`quantity must be a whole number from 1 to ${MAX_QUANTITY}`);
    if (typeof b.occurred_on !== 'string' || !isDay(b.occurred_on)) throw bad('occurred_on must be a date (YYYY-MM-DD)');
    if (b.occurred_on > addDays(todayDenver(), 1) || b.occurred_on < '2020-01-01') throw bad('occurred_on must be a past or current date');
    for (const k of ['item_id', 'kpi_id'] as const) if (b[k] !== undefined && b[k] !== null && !isUuid(b[k])) throw bad(`${k} must be a UUID`);
    const utm = cleanUtm(b.utm);
    await objective(id);
    if (b.item_id) {
      const own = await db.query('SELECT 1 FROM media_items WHERE id = $1 AND objective_id = $2', [b.item_id.toLowerCase(), id]);
      if (!own.rows.length) throw new HttpError(404, 'NOT_FOUND', 'That post is not part of this objective');
    }
    // Only the manual source can be written from the portal. Other sources come from a connector that does not exist yet.
    const { rows } = await db.query(
      `INSERT INTO signup_events (objective_id, item_id, kpi_id, source, quantity, occurred_on, utm, entered_by)
       VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7) RETURNING id, objective_id, item_id, kpi_id, source, quantity, occurred_on::text AS occurred_on, entered_by, created_at`,
      [id, b.item_id?.toLowerCase() ?? null, b.kpi_id?.toLowerCase() ?? null, quantity, b.occurred_on, utm ? JSON.stringify(utm) : null, (req as any).user?.oid ?? null],
    );
    res.set('Cache-Control', 'no-store');
    res.status(201).json(rows[0]);
  }));

  r.get('/objectives/:id/signups', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const o = await objective(id);
    const range = qrange(req, { from: o.flight_start, to: o.flight_end > todayDenver() ? todayDenver() : o.flight_end });
    const [totals, daily, recent] = await Promise.all([
      loadSignupTotals(db, id, range),
      db.query(
        `SELECT occurred_on::text AS day, SUM(quantity) AS n FROM signup_events WHERE objective_id = $1 AND occurred_on >= $2 AND occurred_on <= $3 GROUP BY occurred_on ORDER BY occurred_on`,
        [id, range.from, range.to],
      ),
      db.query(
        `SELECT id, item_id, source, quantity, occurred_on::text AS occurred_on, entered_by, created_at FROM signup_events
          WHERE objective_id = $1 AND occurred_on >= $2 AND occurred_on <= $3 ORDER BY occurred_on DESC, created_at DESC LIMIT 50`,
        [id, range.from, range.to],
      ),
    ]);
    cacheable(res);
    res.json({ range, ...totals, daily: daily.rows.map((d: any) => ({ day: d.day, value: Number(d.n) })), recent: recent.rows });
  }));

  // A wrong manual entry can be removed. A row from a connector (any other source) cannot.
  r.delete('/objectives/:id/signups/:sid', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const sid = uuidParam(req.params.sid, 'sid');
    const { rows } = await db.query(`DELETE FROM signup_events WHERE id = $1 AND objective_id = $2 AND source = 'manual' RETURNING id`, [sid, id]);
    if (!rows.length) throw new HttpError(404, 'NOT_FOUND', 'No such manual signup entry');
    res.status(204).end();
  }));

  return r;
}
