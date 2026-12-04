import ytMap from './fixtures/map.youtube.json';
import ttMap from './fixtures/map.tiktok.json';
import { DIMS, METRICS, registryHash } from '../src/core/registry';
import { canCompare, checkReading, dimKey, emptyResponse, failed, notOffered, ok, parseDimKey, pending, restricted, rollup } from '../src/core/availability';
import { derive, engagementRate, interactionsStd, netFollowsFromGauge, DERIVED_NAMES } from '../src/core/derive';
import { mapObservations, validateRules } from '../src/core/mapping';
import type { MapRule, NativeObs } from '../src/core/types';

const R = (value_sum: number | null, n_ok = 1, n_na = 0, n_pending = 0) => ({ value_sum, n_ok, n_na, n_pending });

describe('registry', () => {
  it('has the 38 canonical metrics, each once, with consistent fields', () => {
    expect(METRICS).toHaveLength(38);
    expect(new Set(METRICS.map((m) => m.metric)).size).toBe(38);
    const names = new Set(METRICS.map((m) => m.metric));
    for (const m of METRICS) {
      expect(m.definition.length).toBeGreaterThan(5);
      if (m.agg_time === 'avg_w') expect(names.has(m.agg_weight as string)).toBe(true);
      else expect(m.agg_weight).toBeNull();
    }
  });
  it('has the 18 dimensions and a stable hash', () => {
    expect(DIMS).toHaveLength(18);
    expect(registryHash()).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('availability', () => {
  it('stores not available as null, never 0', () => {
    for (const r of [notOffered(), emptyResponse(), pending(), restricted('under_5_viewers'), failed('boom')]) {
      expect(r.value).toBeNull();
      expect(checkReading(r)).toBe(r);
    }
    expect(ok(0).value).toBe(0);
    expect(() => checkReading({ value: 0, availability: 'na' })).toThrow();
    expect(() => checkReading({ value: null, availability: 'ok' })).toThrow();
  });
  it('rollup adds only ok rows and counts the rest', () => {
    expect(rollup([ok(5), ok(0), notOffered(), pending(), restricted('x'), failed('e')])).toEqual({ value_sum: 5, n_ok: 2, n_na: 3, n_pending: 1 });
    expect(rollup([notOffered()]).value_sum).toBeNull();
  });
  it('compares periods only when both have ok data', () => {
    expect(canCompare(R(1), R(2))).toBe(true);
    expect(canCompare(R(1), R(null, 0, 3))).toBe(false);
  });
  it('writes dim_key sorted, and reads it back', () => {
    expect(dimKey({ gender: 'F', age: '25-34' })).toBe('age=25-34;gender=F');
    expect(dimKey({})).toBe('');
    expect(parseDimKey('age=25-34;gender=F')).toEqual({ age: '25-34', gender: 'F' });
    expect(() => dimKey({ a: '1', b: '2', c: '3', d: '4' })).toThrow(/at most 3/);
    expect(() => dimKey({ a: 'x;y' })).toThrow();
  });
});

describe('derive', () => {
  it('computes the formulas of design 4.3', () => {
    expect(derive('engagement_rate_reach', { interactions_std: R(50), reach: R(1000) }).value).toBeCloseTo(5);
    expect(derive('cpm', { spend: R(20), impressions: R(10000) }).value).toBeCloseTo(2);
    expect(derive('cpc', { spend: R(10), clicks: R(50) }).value).toBeCloseTo(0.2);
    expect(derive('roas', { conversion_value: R(300), spend: R(100) }).value).toBeCloseTo(3);
    expect(derive('delivery_rate', { delivered: R(98), sends: R(100) }).value).toBeCloseTo(0.98);
    expect(derive('viewability', { viewable_impressions: R(70), measurable_impressions: R(100) }).value).toBeCloseTo(0.7);
    expect(derive('net_follows', { follows: R(12), unfollows: R(2) }).value).toBe(10);
    expect(netFollowsFromGauge(100, 130).value).toBe(30);
    expect(netFollowsFromGauge(null, 130).status).toBe('na');
  });
  it('is na when an input is missing, pending, partly na, or the denominator is 0', () => {
    expect(derive('cpm', { spend: R(20) }).status).toBe('na');
    expect(derive('cpm', { spend: R(20), impressions: R(null, 0, 2) }).status).toBe('na');
    expect(derive('cpm', { spend: R(20), impressions: R(5, 1, 0, 1) }).reason).toMatch(/settling/);
    expect(derive('cpm', { spend: R(20), impressions: R(5, 1, 1) }).reason).toMatch(/some objects/);
    expect(derive('cpm', { spend: R(20), impressions: R(0) }).reason).toMatch(/is 0/);
  });
  it('engagement rate falls back from reach to views and names the basis', () => {
    expect(engagementRate({ interactions_std: R(10), reach: R(100), views: R(500) })).toMatchObject({ value: 10, basis: 'reach' });
    expect(engagementRate({ interactions_std: R(10), reach: R(null, 0, 1), views: R(500) })).toMatchObject({ value: 2, basis: 'views' });
  });
  it('ctr falls back from impressions to views', () => {
    expect(derive('ctr', { link_clicks: R(5), views: R(100) })).toMatchObject({ value: 5, basis: 'views' });
  });
  it('interactions_std sums the ok parts only', () => {
    expect(interactionsStd({ likes: ok(10), comments: ok(2), saves: notOffered() })).toMatchObject({ value: 12, status: 'ok' });
    expect(interactionsStd({ saves: notOffered() }).status).toBe('na');
  });
  it('every derived name computes or is na, and unknown names throw', () => {
    for (const n of DERIVED_NAMES) expect(derive(n, {}).status).toBe('na');
    expect(() => derive('nope', {})).toThrow();
  });
});

const nobs = (nativeName: string, value: number | null, dim = '', availability: NativeObs['availability'] = 'ok'): NativeObs => ({
  nativeName, dimKey: dim, period: 'day', periodStart: '2026-12-01', value, availability,
});

describe('mapping engine with the YouTube and TikTok map files', () => {
  it('both files are valid against the registry', () => {
    expect(validateRules(ytMap as MapRule[], METRICS, DIMS)).toEqual([]);
    expect(validateRules(ttMap as MapRule[], METRICS, DIMS)).toEqual([]);
  });
  it('maps YouTube with scales, fixed dimensions and $key', () => {
    const ctx = { objectType: 'video', day: '2026-12-01' };
    const { mapped, unmapped } = mapObservations(
      [nobs('estimatedMinutesWatched', 2), nobs('averageViewPercentage', 50), nobs('engagedViews', 7), nobs('views_by_traffic', 9, 'insightTrafficSourceType=EXT_URL'), nobs('audienceWatchRatio', 1), nobs('mystery', 1)],
      ytMap as MapRule[], ctx, METRICS
    );
    const by = (m: string) => mapped.find((o) => o.metric === m)!;
    expect(by('watch_time_s').value).toBe(120);
    expect(by('avg_watch_pct').value).toBeCloseTo(0.5);
    expect(by('video_views')).toMatchObject({ value: 7, dimKey: 'view_threshold_s=0', quality: 'close' });
    expect(by('views')).toMatchObject({ value: 9, dimKey: 'traffic_source=EXT_URL' });
    expect(unmapped.sort()).toEqual(['audienceWatchRatio', 'mystery']);
  });
  it('maps TikTok and keeps not-available observations as null', () => {
    const { mapped } = mapObservations(
      [nobs('view_count', 100), nobs('like_count', null, '', 'na')],
      ttMap as MapRule[], { objectType: 'short_video', day: '2026-12-01' }, METRICS
    );
    expect(mapped.map((o) => [o.metric, o.value, o.availability])).toEqual([['views', 100, 'ok'], ['likes', null, 'na']]);
  });
  it('respects object type, validity dates and probe status', () => {
    const rules: MapRule[] = [
      { object_type: '*', native_name: 'a', valid_from: '2026-01-01', valid_to: '2026-06-01', canonical: 'likes' },
      { object_type: '*', native_name: 'a', valid_from: '2026-06-01', canonical: 'saves' },
      { object_type: '*', native_name: 'p', valid_from: '2026-01-01', canonical: 'likes', status: 'probe' },
    ];
    const at = (day: string, n: string) => mapObservations([nobs(n, 1)], rules, { objectType: 'post', day }, METRICS).mapped[0]?.metric;
    expect(at('2026-03-01', 'a')).toBe('likes');
    expect(at('2026-07-01', 'a')).toBe('saves');
    expect(at('2026-07-01', 'p')).toBeUndefined();
    expect(mapObservations([nobs('view_count', 1)], ttMap as MapRule[], { objectType: 'post', day: '2026-12-01' }, METRICS).unmapped).toEqual(['view_count']);
  });
  it('sets currency on currency metrics only and refuses unknown metrics', () => {
    const rules: MapRule[] = [
      { object_type: '*', native_name: 'cost_micros', valid_from: '2026-01-01', canonical: 'spend', scale: 0.000001 },
      { object_type: '*', native_name: 'bad', valid_from: '2026-01-01', canonical: 'nope' },
    ];
    const r = mapObservations([nobs('cost_micros', 2500000)], rules, { objectType: 'paid_ad', day: '2026-12-01', currency: 'USD' }, METRICS);
    expect(r.mapped[0]).toMatchObject({ metric: 'spend', value: 2.5, currency: 'USD' });
    expect(() => mapObservations([nobs('bad', 1)], rules, { objectType: 'x', day: '2026-12-01' }, METRICS)).toThrow(/unknown canonical/);
    expect(validateRules(rules, METRICS, DIMS)).toEqual(['*/bad: unknown metric nope']);
  });
});
