// Shared types for the measurement model (design: .review/measurement-design.md, sections 4 to 6).

export type Availability = 'ok' | 'na' | 'pending' | 'restricted' | 'error';
export const AVAILABILITY: readonly Availability[] = ['ok', 'na', 'pending', 'restricted', 'error'];

export type Side = 'organic' | 'paid' | 'messaging';
export type Quality = 'exact' | 'close' | 'proxy';
export type Unit = 'count' | 'seconds' | 'ratio' | 'currency' | 'curve';

/** A row of registry/metrics.json (the table meas_metric_def is a cache of it). */
export interface MetricDef {
  metric: string;
  label: string;
  family: 'exposure' | 'engagement' | 'growth' | 'video' | 'delivery' | 'cost' | 'conversion';
  unit: Unit;
  dedup: 'total' | 'unique' | 'derived';
  additive: boolean;
  agg_time: 'sum' | 'last' | 'avg_w' | 'derived';
  agg_weight: string | null;
  value_kind: 'counter' | 'gauge' | 'rate' | 'curve';
  direction: 'up' | 'down' | 'neutral';
  definition: string;
  status: string;
}

/** A row of registry/dims.json. */
export interface DimDef {
  dim: string;
  label: string;
  domain: 'open' | 'closed';
  values_json: string[];
}

/** What an adapter got from a platform, before mapping. */
export interface NativeObs {
  nativeName: string;
  dimKey: string; // '' for the total
  period: 'lifetime' | 'day' | string;
  periodStart: string; // YYYY-MM-DD, '1970-01-01' for lifetime
  value: number | null; // null unless availability === 'ok'
  availability: Availability;
  reason?: string;
  apiVersion?: string;
}

/** Row of meas_metric_map, in the shape of map.<platform>.json entries. */
export interface MapRule {
  object_type: string; // '*' = every type
  native_name: string;
  valid_from: string; // YYYY-MM-DD
  valid_to?: string | null;
  canonical: string | null; // null = stored natively only
  dim_map?: Record<string, string>; // value '$key' = the native dim value
  scale?: number;
  quality?: Quality;
  caveat?: string;
  status?: 'active' | 'probe' | 'deprecated';
}

export interface CanonicalObs {
  metric: string;
  dimKey: string;
  period: string;
  periodStart: string;
  value: number | null;
  availability: Availability;
  reason?: string;
  quality: Quality;
  currency?: string;
}
