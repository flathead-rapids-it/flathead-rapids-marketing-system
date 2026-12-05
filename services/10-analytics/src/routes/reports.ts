// Dashboard reads (design section 8): overview, trend, breakdown, top, campaign, best-times, freshness.
// Every number is a Scope from rollup/: a value only when ok, plus n_ok/n_na/n_pending and a reason. Empty data is a normal answer.
import express from 'express';
import type { AppDeps } from '../app.js';
import { INTERACTION_PARTS } from '../core/derive.js';
import { countUnlinked, loadCampaign, loadCampaignLinks, loadCampaignNames, loadDaily, loadFreshness, type DailyRowX } from '../queries/index.js';
import { addDays, eachDay, previousRange, todayDenver } from '../rollup/dates.js';
import {
  asScope, bucketSeries, buildObjects, DEFS, delta, followersGaugeNet, median, scopeFor,
  type DayRow, type Grain, type ObjScope, type Scope,
} from '../rollup/index.js';
import { ah, bad, cacheable, qenum, qlimit, qmetric, qname, qrange, qstr, uuidParam, HttpError } from './http.js';

const DERIVED_LABEL: Record<string, { label: string; unit: string; direction: 'up' | 'down' | 'neutral' }> = {
  engagement_rate: { label: 'Engagement rate', unit: 'percent', direction: 'up' },
  net_follows: { label: 'Net followers', unit: 'count', direction: 'up' },
  ctr: { label: 'Click-through rate', unit: 'percent', direction: 'up' },
  cpm: { label: 'Cost per 1,000 impressions', unit: 'currency', direction: 'down' },
  cpc: { label: 'Cost per click', unit: 'currency', direction: 'down' },
  cpv: { label: 'Cost per view', unit: 'currency', direction: 'down' },
  cpa: { label: 'Cost per conversion', unit: 'currency', direction: 'down' },
};
const meta = (metric: string) => {
  const d = DEFS.get(metric);
  if (d) return { label: d.label, unit: d.unit as string, direction: d.direction };
  return DERIVED_LABEL[metric] ?? { label: metric, unit: 'ratio', direction: 'neutral' as const };
};

/** Inputs a card needs. Derived names read every metric, which is cheap at this size. */
function inputsFor(metrics: string[]): string[] | undefined {
  const out = new Set<string>();
  for (const m of metrics) {
    if (!DEFS.has(m)) return undefined;
    out.add(m);
    if (m === 'interactions_std') INTERACTION_PARTS.forEach((p) => out.add(p));
  }
  return [...out];
}

const stripInfo = (rows: DailyRowX[]): DayRow[] => rows;

/** One metric (registry or derived) over rows. net_follows falls back to followers at the end minus the start. */
function compute(metric: string, rows: DayRow[]): Scope {
  const s = scopeFor(metric, buildObjects(rows));
  if (metric === 'net_follows' && s.value === null) {
    const g = followersGaugeNet(rows);
    if (g.status === 'ok') return asScope(g, 1);
  }
  return s;
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const i of items) { const k = key(i); m.set(k, [...(m.get(k) ?? []), i]); }
  return m;
}

const platformOf = (req: express.Request) => qname(req, 'platform');
const sideOf = (req: express.Request) => qenum(req, 'side', ['organic', 'paid', 'messaging'] as const);

/** KPI cards for a set of rows that cover the previous and the current period. */
function cards(metrics: string[], rows: DayRow[], cur: { from: string; to: string }, prev: { from: string; to: string } | null) {
  const curRows = rows.filter((r) => r.day >= cur.from && r.day <= cur.to);
  const prevRows = prev ? rows.filter((r) => r.day >= prev.from && r.day <= prev.to) : null;
  const sparkFrom = cur.to > addDays(cur.from, 27) ? addDays(cur.to, -27) : cur.from;
  const sparkDays = eachDay(sparkFrom, cur.to);
  const platforms = [...new Set(curRows.map((r) => r.platform))].sort();
  return metrics.map((metric) => {
    const m = meta(metric);
    const current = compute(metric, curRows);
    const previous = prevRows ? compute(metric, prevRows) : null;
    return {
      metric,
      ...m,
      current,
      previous,
      delta: delta(current, previous, m.direction),
      sparkline: bucketSeries(curRows.filter((r) => r.day >= sparkFrom), sparkDays, 'day', (o) => scopeFor(metric, o)).map((b) => ({ day: b.period, value: b.scope.value })),
      by_platform: Object.fromEntries(platforms.map((p) => [p, compute(metric, curRows.filter((r) => r.platform === p))])),
    };
  });
}

const OVERVIEW = ['views', 'reach', 'engagement_rate', 'net_follows', 'link_clicks'];
const OVERVIEW_INPUTS = ['views', 'reach', 'interactions_std', ...INTERACTION_PARTS, 'follows', 'unfollows', 'followers', 'link_clicks', 'spend'];

function summary(rows: DailyRowX[]) {
  const objs = new Map<string, DailyRowX>();
  for (const r of rows) if (r.objectType !== 'account') objs.set(r.objectId, r);
  const settling = [...objs.values()].filter((o) => o.status === 'active' && !o.settled_at).length;
  return { total: objs.size, settling };
}

export function reportRoutes(deps: AppDeps): express.Router {
  const r = express.Router();
  const db = deps.db;

  r.get('/overview', ah(async (req, res) => {
    const range = qrange(req);
    const compare = qenum(req, 'compare', ['prev', 'none'] as const, 'prev');
    const prev = compare === 'prev' ? previousRange(range.from, range.to) : null;
    const platform = platformOf(req);
    const side = sideOf(req);
    const rows = await loadDaily(db, { from: prev?.from ?? range.from, to: range.to, platform, side, metrics: OVERVIEW_INPUTS });
    const curRows = rows.filter((x) => x.day >= range.from);
    const metrics = curRows.some((x) => x.side === 'paid') ? [...OVERVIEW, 'spend'] : OVERVIEW;
    cacheable(res);
    res.json({
      range, previous: prev, filters: { platform: platform ?? null, side: side ?? null },
      empty: curRows.length === 0,
      objects: summary(curRows),
      unlinked_objects: await countUnlinked(db),
      cards: cards(metrics, stripInfo(rows), range, prev),
    });
  }));

  r.get('/trend', ah(async (req, res) => {
    const metric = qmetric(req)!;
    const range = qrange(req);
    const grain = qenum(req, 'grain', ['day', 'week'] as const, 'day') as Grain;
    const split = qenum(req, 'split', ['platform', 'object_type'] as const);
    const campaignId = qstr(req, 'campaign_id') === undefined ? undefined : uuidParam(qstr(req, 'campaign_id'), 'campaign_id');
    const rows = await loadDaily(db, { ...range, platform: platformOf(req), campaignId, metrics: inputsFor([metric]) });
    const days = eachDay(range.from, range.to);
    const groups = split ? groupBy(rows, (x) => (split === 'platform' ? x.platform : x.objectType)) : new Map([['all', rows]]);
    if (!groups.size) groups.set('all', []);
    cacheable(res);
    res.json({
      metric, ...meta(metric), grain, range, empty: rows.length === 0,
      series: [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, rs]) => ({
        key,
        points: bucketSeries(rs, days, grain, (o) => scopeFor(metric, o)).map((b) => ({ period: b.period, ...b.scope })),
      })),
    });
  }));

  r.get('/breakdown', ah(async (req, res) => {
    const by = qenum(req, 'by', ['platform', 'campaign', 'object_type', 'side'] as const);
    if (!by) throw bad('by is required');
    const metrics = (qstr(req, 'metrics', 500) ?? 'views,interactions_std,link_clicks').split(',').map((m) => m.trim()).filter(Boolean);
    if (!metrics.length || metrics.length > 10) throw bad('metrics must list 1 to 10 names');
    for (const m of metrics) if (!/^[a-z0-9_]+$/.test(m) || (!DEFS.has(m) && !DERIVED_LABEL[m])) throw bad(`Unknown metric: ${m}`);
    const range = qrange(req);
    const all = await loadDaily(db, { ...range, platform: platformOf(req), side: sideOf(req), metrics: inputsFor(metrics) });
    const links = by === 'campaign' ? await loadCampaignLinks(db) : new Map<string, string>();
    // Account objects carry account-wide numbers (reach, followers). They belong to a platform, not to a campaign or a post type.
    const rows = by === 'platform' || by === 'side' ? all : all.filter((x) => x.objectType !== 'account');
    const keyOf = (x: DailyRowX) => (by === 'platform' ? x.platform : by === 'side' ? x.side : by === 'object_type' ? x.objectType : links.get(x.objectId) ?? 'unlinked');
    const names = by === 'campaign' ? await loadCampaignNames(db, [...new Set(rows.map(keyOf))].filter((k) => k !== 'unlinked')) : new Map<string, string>();
    const out = [...groupBy(rows, keyOf).entries()].map(([key, rs]) => {
      const objs: ObjScope[] = buildObjects(rs);
      return {
        key,
        label: by === 'campaign' ? (key === 'unlinked' ? 'Other posts' : names.get(key) ?? key) : key,
        n_objects: objs.filter((o) => o.objectType !== 'account').length,
        metrics: Object.fromEntries(metrics.map((m) => [m, scopeFor(m, objs)])),
      };
    });
    out.sort((a, b) => (b.metrics[metrics[0]].value ?? -1) - (a.metrics[metrics[0]].value ?? -1) || (a.key < b.key ? -1 : 1));
    cacheable(res);
    res.json({ by, range, metrics, empty: rows.length === 0, rows: out });
  }));

  r.get('/top', ah(async (req, res) => {
    const metric = qmetric(req)!;
    if (!DEFS.has(metric)) throw bad('top ranks a registry metric');
    const range = qrange(req);
    const limit = qlimit(req, 5, 50);
    const rows = await loadDaily(db, { ...range, platform: platformOf(req), side: sideOf(req), objectType: qname(req, 'object_type'), metrics: inputsFor([metric]) });
    const info = new Map(rows.map((x) => [x.objectId, x]));
    const objs = buildObjects(rows).filter((o) => o.objectType !== 'account');
    const dir = qenum(req, 'order', ['desc', 'asc'] as const, 'desc') === 'asc' ? -1 : 1; // asc = lowest first (bottom posts)
    const ranked = objs.filter((o) => o.readings[metric]?.availability === 'ok').sort((a, b) => dir * ((b.readings[metric].value as number) - (a.readings[metric].value as number)) || (a.id < b.id ? -1 : 1));
    const now = Date.now();
    cacheable(res);
    res.json({
      metric, ...meta(metric), range, empty: rows.length === 0,
      unavailable: objs.length - ranked.length,
      items: ranked.slice(0, limit).map((o) => {
        const i = info.get(o.id)!;
        const rd = o.readings[metric];
        return {
          object_id: o.id, title: i.title, platform: o.platform, object_type: o.objectType, permalink: i.permalink,
          published_at: i.published_at, age_s: i.published_at ? Math.max(0, Math.round((now - Date.parse(i.published_at)) / 1000)) : null,
          thumbnail: typeof i.attrs.thumbnail === 'string' ? i.attrs.thumbnail : null,
          value: rd.value, availability: rd.availability, as_of: rd.asOf ?? null,
        };
      }),
    });
  }));

  r.get('/campaigns/:id', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const campaign = await loadCampaign(db, id);
    if (!campaign) throw new HttpError(404, 'NOT_FOUND', 'Campaign not found');
    const today = todayDenver();
    const flightTo = campaign.flight_end < today ? campaign.flight_end : today;
    const range = qrange(req, campaign.flight_start <= flightTo ? { from: campaign.flight_start, to: flightTo } : undefined);
    const compare = qenum(req, 'compare', ['prev', 'none'] as const, 'none');
    const prev = compare === 'prev' ? previousRange(range.from, range.to) : null;
    const rows = await loadDaily(db, { from: prev?.from ?? range.from, to: range.to, campaignId: id, metrics: OVERVIEW_INPUTS });
    const curRows = rows.filter((x) => x.day >= range.from);
    const objs = buildObjects(curRows).filter((o) => o.objectType !== 'account');
    const info = new Map(curRows.map((x) => [x.objectId, x]));
    cacheable(res);
    res.json({
      campaign, range, previous: prev, empty: curRows.length === 0, objects_summary: summary(curRows),
      cards: cards(curRows.some((x) => x.side === 'paid') ? [...OVERVIEW, 'spend'] : OVERVIEW, stripInfo(rows), range, prev),
      platforms: [...groupBy(objs, (o) => o.platform).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([platform, os]) => ({
        platform, n_objects: os.length,
        metrics: Object.fromEntries(['views', 'interactions_std', 'link_clicks'].map((m) => [m, scopeFor(m, os)])),
      })),
      objects: objs.map((o) => {
        const i = info.get(o.id)!;
        return {
          object_id: o.id, title: i.title, platform: o.platform, object_type: o.objectType, permalink: i.permalink, published_at: i.published_at,
          status: i.status, settled: Boolean(i.settled_at),
          metrics: Object.fromEntries(['views', 'interactions_std', 'link_clicks'].map((m) => [m, scopeFor(m, [o])])),
        };
      }),
    });
  }));

  r.get('/best-times', ah(async (req, res) => {
    const MIN_POSTS = 30;
    const to = todayDenver();
    const rows = await loadDaily(db, { from: addDays(to, -364), to, platform: platformOf(req), objectType: qname(req, 'object_type'), metrics: ['views'] });
    const info = new Map(rows.map((x) => [x.objectId, x]));
    const objs = buildObjects(rows).filter((o) => o.objectType !== 'account' && o.readings.views?.availability === 'ok' && info.get(o.id)?.published_at);
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
    const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const cells = new Map<string, number[]>();
    for (const o of objs) {
      const parts = Object.fromEntries(fmt.formatToParts(new Date(info.get(o.id)!.published_at!)).map((p) => [p.type, p.value]));
      const k = `${DOW.indexOf(parts.weekday)}:${Number(parts.hour)}`;
      cells.set(k, [...(cells.get(k) ?? []), o.readings.views.value as number]);
    }
    cacheable(res);
    res.json({
      timezone: 'America/Denver', metric: 'views', posts: objs.length, min_posts: MIN_POSTS, enough: objs.length >= MIN_POSTS,
      cells: [...cells.entries()].map(([k, v]) => { const [dow, hour] = k.split(':').map(Number); return { dow, hour, n_posts: v.length, median: median(v) }; })
        .sort((a, b) => a.dow - b.dow || a.hour - b.hour),
    });
  }));

  r.get('/freshness', ah(async (_req, res) => {
    const f = await loadFreshness(db);
    const counts = new Map(f.counts.map((c: any) => [String(c.account_id), c]));
    const stale = f.lastTick !== null && Date.now() - Date.parse(f.lastTick) > 26 * 3600 * 1000;
    cacheable(res);
    res.json({
      last_tick_at: f.lastTick, stale,
      accounts: f.accounts.map((a: any) => ({
        id: a.id, platform: a.platform, display_name: a.display_name, status: a.status,
        last_ok_at: a.last_ok_at ? new Date(a.last_ok_at).toISOString() : null,
        blocked_until: a.blocked_until ? new Date(a.blocked_until).toISOString() : null,
        last_error: a.last_error ?? null,
        stalled: Number(counts.get(String(a.id))?.stalled ?? 0),
        settling: Number(counts.get(String(a.id))?.settling ?? 0),
      })),
    });
  }));

  return r;
}
