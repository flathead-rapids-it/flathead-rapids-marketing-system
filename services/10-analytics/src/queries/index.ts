// SQL for the read API. Parameterized only. Rows are read as they are stored; the math lives in rollup/.
import type { Queryable } from '../app.js';
import type { DayRow } from '../rollup/index.js';
import { splitOf, type SplitRow } from '../rollup/audience.js';
import { windowOf, type WindowRow } from '../rollup/reach.js';

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export interface DailyFilter {
  from: string;
  to: string;
  metrics?: string[];
  platform?: string;
  side?: string;
  objectType?: string;
  /** An objective id: only objects linked to it (link kind 'objective'). */
  campaignId?: string;
  objectId?: string;
}

export interface ObjectInfo {
  id: string;
  title: string | null;
  permalink: string | null;
  published_at: string | null;
  attrs: Record<string, unknown>;
  status: string;
  settled_at: string | null;
}

export type DailyRowX = DayRow & ObjectInfo;

/**
 * Daily values (dim_key '' only) for objects, with platform and side.
 * shortcut: no index on meas_obs_daily(day), so this reads by primary key order and filters; fine for hundreds of
 * objects. Add an index in a migration if the table passes about 1 million rows.
 */
export async function loadDaily(db: Queryable, f: DailyFilter): Promise<DailyRowX[]> {
  const p: unknown[] = [f.from, f.to];
  const where = ["d.dim_key = ''", 'd.day >= $1', 'd.day <= $2'];
  const add = (sql: (n: number) => string, v: unknown) => { p.push(v); where.push(sql(p.length)); };
  if (f.platform) add((n) => `o.platform = $${n}`, f.platform);
  if (f.side) add((n) => `p.side = $${n}`, f.side);
  if (f.objectType) add((n) => `o.object_type = $${n}`, f.objectType);
  if (f.objectId) add((n) => `d.object_id = $${n}`, f.objectId);
  if (f.metrics?.length) {
    const ph = f.metrics.map((m) => { p.push(m); return `$${p.length}`; });
    where.push(`d.metric IN (${ph.join(', ')})`);
  }
  let join = '';
  if (f.campaignId) {
    p.push(f.campaignId);
    join = `JOIN meas_link l ON l.object_id = d.object_id AND l.target_kind = 'objective' AND l.target_id = $${p.length}`;
  }
  const { rows } = await db.query(
    `SELECT d.object_id, d.metric, to_char(d.day, 'YYYY-MM-DD') AS day, d.value, d.availability, d.currency,
            o.platform, o.object_type, o.title, o.permalink, o.published_at, o.attrs, o.status, o.settled_at, p.side
       FROM meas_obs_daily d
       JOIN meas_object o ON o.id = d.object_id
       JOIN meas_platform p ON p.platform = o.platform
       ${join}
      WHERE ${where.join(' AND ')}`,
    p,
  );
  return rows.map((r) => ({
    objectId: String(r.object_id),
    objectType: r.object_type,
    platform: r.platform,
    side: r.side,
    metric: r.metric,
    day: r.day,
    value: num(r.value),
    availability: r.availability,
    currency: r.currency ?? null,
    id: String(r.object_id),
    title: r.title ?? null,
    permalink: r.permalink ?? null,
    published_at: r.published_at ? new Date(r.published_at).toISOString() : null,
    attrs: r.attrs && typeof r.attrs === 'object' ? r.attrs : {},
    status: r.status,
    settled_at: r.settled_at ? new Date(r.settled_at).toISOString() : null,
  }));
}

/** Whole-account reach numbers (one per platform, window and day) stored on the account objects. dim_key window=N rows are not read by loadDaily. */
export async function loadAccountReach(db: Queryable, f: { from: string; to: string; platform?: string }): Promise<WindowRow[]> {
  const p: unknown[] = [f.from, f.to];
  const plat = f.platform ? (p.push(f.platform), ` AND o.platform = $${p.length}`) : '';
  const { rows } = await db.query(
    `SELECT o.platform, d.dim_key, to_char(d.day, 'YYYY-MM-DD') AS day, d.value, d.availability
       FROM meas_obs_daily d JOIN meas_object o ON o.id = d.object_id
      WHERE o.object_type = 'account' AND d.metric = 'reach' AND d.dim_key LIKE 'window=%' AND d.day >= $1 AND d.day <= $2${plat}`,
    p,
  );
  return rows.map((r) => ({ platform: r.platform, day: r.day, window: windowOf(r.dim_key), value: num(r.value), availability: r.availability })).filter((r) => r.window > 0);
}

/** Reach split by follower or not (Instagram), stored on the account objects as dim_key follow_type=...;window=N. */
export async function loadReachSplit(db: Queryable, f: { from: string; to: string; platform?: string }): Promise<SplitRow[]> {
  const p: unknown[] = [f.from, f.to];
  const plat = f.platform ? (p.push(f.platform), ` AND o.platform = $${p.length}`) : '';
  const { rows } = await db.query(
    `SELECT o.platform, d.dim_key, to_char(d.day, 'YYYY-MM-DD') AS day, d.value, d.availability
       FROM meas_obs_daily d JOIN meas_object o ON o.id = d.object_id
      WHERE o.object_type = 'account' AND d.metric = 'reach' AND d.dim_key LIKE 'follow_type=%' AND d.day >= $1 AND d.day <= $2${plat}`,
    p,
  );
  return rows.flatMap((r) => {
    const s = splitOf(r.dim_key);
    return s ? [{ platform: r.platform, day: r.day, window: s.window, part: s.part, value: num(r.value), availability: r.availability }] : [];
  });
}

/** object id -> objective id (first by id when an object is linked to several). Objects with no link are absent. Old 'campaign' links are not read: the old campaigns are gone. */
export async function loadCampaignLinks(db: Queryable, campaignId?: string): Promise<Map<string, string>> {
  const { rows } = await db.query(
    `SELECT object_id, target_id FROM meas_link WHERE target_kind = 'objective'${campaignId ? ' AND target_id = $1' : ''} ORDER BY target_id DESC`,
    campaignId ? [campaignId] : [],
  );
  return new Map(rows.map((r) => [String(r.object_id), String(r.target_id)])); // later rows win, so the smallest id stays
}

export async function loadCampaignNames(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT id, name FROM objectives WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`, ids);
  return new Map(rows.map((r) => [String(r.id), String(r.name)]));
}

/** The objective, in the shape the campaign page already reads (flight_*), plus its own words. An ongoing objective runs to today. */
export async function loadCampaign(db: Queryable, id: string) {
  const { rows } = await db.query(
    `SELECT id, name, objective_type AS objective, status, 'free' AS media_type, goal_statement,
            to_char(start_date, 'YYYY-MM-DD') AS flight_start, to_char(COALESCE(end_date, CURRENT_DATE), 'YYYY-MM-DD') AS flight_end,
            to_char(end_date, 'YYYY-MM-DD') AS end_date FROM objectives WHERE id = $1`,
    [id],
  );
  return rows[0] as { id: string; name: string; objective: string; status: string; media_type: string; goal_statement: string; flight_start: string; flight_end: string; end_date: string | null } | undefined;
}

export async function countUnlinked(db: Queryable): Promise<number> {
  const { rows } = await db.query(
    `SELECT COUNT(*) AS n FROM meas_object o
      WHERE o.object_type <> 'account' AND o.status <> 'gone'
        AND NOT EXISTS (SELECT 1 FROM meas_link l WHERE l.object_id = o.id AND l.target_kind = 'objective')`,
  );
  return Number(rows[0]?.n ?? 0);
}

export async function loadObject(db: Queryable, id: string) {
  const { rows } = await db.query(
    `SELECT o.id, o.account_id, o.platform, o.platform_object_id, o.object_type, o.parent_id, o.title, o.permalink, o.duration_s,
            o.published_at, o.ended_at, o.attrs, o.status, o.next_fetch_at, o.last_fetched_at, o.settled_at, o.last_error, p.side
       FROM meas_object o JOIN meas_platform p ON p.platform = o.platform WHERE o.id = $1`,
    [id],
  );
  return rows[0] as Record<string, any> | undefined;
}

export async function loadObjectLinks(db: Queryable, id: string) {
  const { rows } = await db.query('SELECT link_type, target_kind, target_id, source FROM meas_link WHERE object_id = $1 ORDER BY link_type, target_kind, target_id', [id]);
  return rows as { link_type: string; target_kind: string; target_id: string; source: string }[];
}

export interface ObsRow {
  metric: string;
  dim_key: string;
  period: string;
  period_start: string;
  slot: number;
  fetched_at: string;
  value: number | null;
  availability: string;
  reason: string | null;
  currency: string | null;
  quality: string;
  age_s: number | null;
}

/** All canonical observations of one object (a post has a few thousand at most), optionally for one metric. */
export async function loadObs(db: Queryable, objectId: string, metric?: string): Promise<ObsRow[]> {
  const { rows } = await db.query(
    `SELECT metric, dim_key, period, to_char(period_start, 'YYYY-MM-DD') AS period_start, slot, fetched_at, value, availability, reason, currency, quality, age_s
       FROM meas_obs WHERE object_id = $1${metric ? ' AND metric = $2' : ''} ORDER BY fetched_at`,
    metric ? [objectId, metric] : [objectId],
  );
  return rows.map((r) => ({ ...r, value: num(r.value), fetched_at: new Date(r.fetched_at).toISOString() }));
}

export async function loadObjectDaily(db: Queryable, objectId: string, metric: string, dimKey: string) {
  const { rows } = await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, value, availability, currency, basis FROM meas_obs_daily
      WHERE object_id = $1 AND metric = $2 AND dim_key = $3 ORDER BY day`,
    [objectId, metric, dimKey],
  );
  return rows.map((r) => ({ ...r, value: num(r.value) }));
}

export async function loadCurves(db: Queryable, objectId: string) {
  const { rows } = await db.query('SELECT curve, slot, fetched_at, points FROM meas_curve WHERE object_id = $1 ORDER BY curve, slot', [objectId]);
  const latest = new Map<string, any>();
  for (const r of rows) latest.set(r.curve, r); // ordered by slot, so the last one wins
  return [...latest.values()].map((r) => ({ curve: r.curve, slot: r.slot, fetched_at: new Date(r.fetched_at).toISOString(), points: r.points }));
}

export async function loadFreshness(db: Queryable) {
  const [accounts, counts, tick] = await Promise.all([
    db.query(
      `SELECT a.id, a.platform, a.display_name, a.status, s.last_ok_at, s.blocked_until, s.last_error
         FROM meas_account a LEFT JOIN meas_adapter_state s ON s.account_id = a.id ORDER BY a.platform, a.display_name`,
    ),
    db.query(
      `SELECT account_id,
              SUM(CASE WHEN status = 'stalled' THEN 1 ELSE 0 END) AS stalled,
              SUM(CASE WHEN status = 'active' AND settled_at IS NULL THEN 1 ELSE 0 END) AS settling
         FROM meas_object GROUP BY account_id`,
    ),
    db.query(`SELECT MAX(finished_at) AS at FROM meas_run WHERE kind = 'tick' AND errors = 0`),
  ]);
  return { accounts: accounts.rows, counts: counts.rows, lastTick: tick.rows[0]?.at ? new Date(tick.rows[0].at).toISOString() : null };
}

export async function markRefresh(db: Queryable, id: string): Promise<'queued' | 'too_soon' | 'missing'> {
  // One statement, so two clicks cannot both pass. Allowed when it was not fetched in the last 10 minutes and is not already queued.
  const upd = await db.query(
    `UPDATE meas_object SET next_fetch_at = NOW(), fail_count = 0, status = CASE WHEN status = 'stalled' THEN 'active' ELSE status END, updated_at = NOW()
      WHERE id = $1 AND status <> 'gone' AND (last_fetched_at IS NULL OR last_fetched_at < NOW() - INTERVAL '10 minutes')
        AND (status = 'stalled' OR next_fetch_at IS NULL OR next_fetch_at > NOW())
      RETURNING id`,
    [id],
  );
  if (upd.rows.length) return 'queued';
  const { rows } = await db.query('SELECT 1 FROM meas_object WHERE id = $1', [id]);
  return rows.length ? 'too_soon' : 'missing';
}

export async function insertLink(db: Queryable, objectId: string, campaignId: string, linkType: string) {
  await db.query(
    `INSERT INTO meas_link (object_id, link_type, target_kind, target_id, source) VALUES ($1, $2, 'objective', $3, 'manual') ON CONFLICT DO NOTHING`,
    [objectId, linkType, campaignId],
  );
}

/** object id -> item id, for the objects of one objective (link kind 'item'). */
export async function loadItemLinks(db: Queryable, objectiveId: string): Promise<Map<string, string>> {
  const { rows } = await db.query(
    `SELECT i.object_id, i.target_id FROM meas_link i
      WHERE i.target_kind = 'item' AND EXISTS (SELECT 1 FROM meas_link o WHERE o.object_id = i.object_id AND o.target_kind = 'objective' AND o.target_id = $1)`,
    [objectiveId],
  );
  return new Map(rows.map((r) => [String(r.object_id), String(r.target_id)]));
}

/** Signups of an objective in a range: the total and the split by source. Counts only. */
export async function loadSignupTotals(db: Queryable, objectiveId: string, range: { from: string; to: string }) {
  const { rows } = await db.query(
    `SELECT source, COALESCE(SUM(quantity), 0) AS n FROM signup_events
      WHERE objective_id = $1 AND occurred_on >= $2 AND occurred_on <= $3 GROUP BY source ORDER BY source`,
    [objectiveId, range.from, range.to],
  );
  const by_source = Object.fromEntries(rows.map((r) => [String(r.source), Number(r.n)]));
  return { total: Object.values(by_source).reduce((a, b) => a + b, 0), by_source };
}

/** The first day each metric has a stored number (any object, any dimension). Tells "no data a year ago" from "tracking had not begun". */
export async function loadFirstDays(db: Queryable): Promise<Record<string, string>> {
  const { rows } = await db.query(`SELECT metric, to_char(min(day), 'YYYY-MM-DD') AS first_day FROM meas_obs_daily GROUP BY metric`);
  return Object.fromEntries(rows.filter((r) => typeof r.metric === 'string' && typeof r.first_day === 'string').map((r) => [r.metric, r.first_day]));
}
