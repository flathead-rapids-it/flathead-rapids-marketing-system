// One post, Reel or ad: header, latest values, metric drill-down, curves, and the two manager actions.
import express from 'express';
import type { AppDeps } from '../app.js';
import { engagementRate } from '../core/derive.js';
import { rollup } from '../core/availability.js';
import { insertLink, loadCampaign, loadCampaignNames, loadCurves, loadObject, loadObjectDaily, loadObjectLinks, loadObs, markRefresh, type ObsRow } from '../queries/index.js';
import { DEFS } from '../rollup/index.js';
import { ah, bad, cacheable, HttpError, isUuid, qmetric, qstr, uuidParam } from './http.js';
import { METRICS } from '../core/registry.js';

const notFound = () => new HttpError(404, 'NOT_FOUND', 'Object not found');
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** Latest reading per metric for dim_key ''. A lifetime row beats a day row; among equals the newest fetch wins. */
function latestByMetric(obs: ObsRow[]): Map<string, ObsRow> {
  const best = new Map<string, ObsRow>();
  for (const o of obs) {
    if (o.dim_key !== '') continue;
    const cur = best.get(o.metric);
    const rank = (x: ObsRow) => (x.period === 'lifetime' ? 1 : 0);
    if (!cur || rank(o) > rank(cur) || (rank(o) === rank(cur) && o.fetched_at >= cur.fetched_at)) best.set(o.metric, o);
  }
  return best;
}

export function objectRoutes(deps: AppDeps): express.Router {
  const r = express.Router();
  const db = deps.db;

  r.get('/objects/:id', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const o = await loadObject(db, id);
    if (!o) throw notFound();
    const [obs, links] = await Promise.all([loadObs(db, id), loadObjectLinks(db, id)]);
    const names = await loadCampaignNames(db, links.filter((l) => l.target_kind === 'objective').map((l) => l.target_id));
    const latest = latestByMetric(obs);
    const metrics = METRICS.filter((m) => latest.has(m.metric)).map((m) => {
      const x = latest.get(m.metric)!;
      return { metric: m.metric, label: m.label, family: m.family, unit: m.unit, value: x.availability === 'ok' ? x.value : null, availability: x.availability, reason: x.reason, quality: x.quality, currency: x.currency, fetched_at: x.fetched_at, age_s: x.age_s };
    });
    // Engagement rate for this one object, from its own latest values and with its basis.
    const totals: Record<string, ReturnType<typeof rollup>> = {};
    for (const [m, x] of latest) totals[m] = rollup([{ value: x.value, availability: x.availability as any }]);
    const er = engagementRate(totals);
    const dims = new Map<string, number>();
    for (const x of obs) if (x.dim_key !== '') dims.set(x.metric, (dims.get(x.metric) ?? 0) + 1);
    cacheable(res);
    res.json({
      object: {
        id: o.id, platform: o.platform, side: o.side, object_type: o.object_type, title: o.title, permalink: o.permalink,
        duration_s: o.duration_s === null ? null : Number(o.duration_s), published_at: iso(o.published_at), status: o.status,
        settled: Boolean(o.settled_at), settled_at: iso(o.settled_at), last_fetched_at: iso(o.last_fetched_at), next_fetch_at: iso(o.next_fetch_at),
        last_error: o.status === 'stalled' ? o.last_error ?? null : null,
      },
      empty: obs.length === 0,
      metrics,
      derived: { engagement_rate: { value: er.value, availability: er.status, reason: er.reason ?? null, basis: er.basis ?? null } },
      metrics_with_breakdown: [...dims.keys()].filter((m) => DEFS.has(m)),
      links: links.map((l) => ({ ...l, name: l.target_kind === 'objective' ? names.get(l.target_id) ?? null : null })),
    });
  }));

  // Metric drill-down: every snapshot, the daily rows, and the latest value of each breakdown (dim_key) of one metric.
  r.get('/objects/:id/series', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const metric = qmetric(req)!;
    if (!DEFS.has(metric)) throw bad('series reads a registry metric');
    const dimKey = qstr(req, 'dim_key', 200) ?? '';
    if (dimKey !== '' && !/^[a-z_]+=[^;=]+(;[a-z_]+=[^;=]+){0,2}$/.test(dimKey)) throw bad('dim_key is not valid');
    const o = await loadObject(db, id);
    if (!o) throw notFound();
    const [obs, daily] = await Promise.all([loadObs(db, id, metric), loadObjectDaily(db, id, metric, dimKey)]);
    const latest = new Map<string, ObsRow>();
    for (const x of obs) if (x.dim_key !== '') latest.set(x.dim_key, x);
    cacheable(res);
    res.json({
      object_id: id, metric, label: DEFS.get(metric)!.label, unit: DEFS.get(metric)!.unit, dim_key: dimKey,
      empty: obs.length === 0 && daily.length === 0,
      snapshots: obs.filter((x) => x.dim_key === dimKey).map((x) => ({ age_s: x.age_s, fetched_at: x.fetched_at, period: x.period, period_start: x.period_start, value: x.availability === 'ok' ? x.value : null, availability: x.availability, reason: x.reason, quality: x.quality })),
      daily: daily.map((x) => ({ day: x.day, value: x.availability === 'ok' ? x.value : null, availability: x.availability, basis: x.basis })),
      breakdown: [...latest.values()].sort((a, b) => (a.dim_key < b.dim_key ? -1 : 1)).map((x) => ({ dim_key: x.dim_key, value: x.availability === 'ok' ? x.value : null, availability: x.availability, reason: x.reason, fetched_at: x.fetched_at })),
    });
  }));

  r.get('/objects/:id/curves', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    if (!(await loadObject(db, id))) throw notFound();
    cacheable(res);
    res.json({ object_id: id, curves: await loadCurves(db, id) });
  }));

  r.post('/objects/:id/refresh', ah(async (req, res) => {
    const id = uuidParam(req.params.id);
    const out = await markRefresh(db, id);
    if (out === 'missing') throw notFound();
    if (out === 'too_soon') throw new HttpError(429, 'TOO_SOON', 'This object was fetched less than 10 minutes ago or is already queued');
    res.set('Cache-Control', 'no-store');
    res.status(202).json({ status: 'queued' });
  }));

  r.post('/link', ah(async (req, res) => {
    const { object_id } = req.body ?? {};
    const campaign_id = req.body?.objective_id ?? req.body?.campaign_id; // the objective id; campaign_id is the old name
    if (!isUuid(object_id) || !isUuid(campaign_id)) throw bad('object_id and campaign_id must be UUIDs');
    const o = await loadObject(db, object_id.toLowerCase());
    if (!o) throw notFound();
    if (!(await loadCampaign(db, campaign_id.toLowerCase()))) throw new HttpError(404, 'NOT_FOUND', 'Objective not found');
    await insertLink(db, o.id, campaign_id.toLowerCase(), o.side === 'paid' ? 'paid_for' : 'organic_of');
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ status: 'linked' });
  }));

  return r;
}
