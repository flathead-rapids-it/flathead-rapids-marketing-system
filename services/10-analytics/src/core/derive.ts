// Derived metrics, computed at read time from rollup sums (design 4.3). Pure, never stored, never averaged.
// The caller makes sure every input comes from the same platform, object type, period and dimension key
// (and the same currency, attr_window or view_threshold_s where the formula needs it).
import type { Rollup } from './availability.js';

export type Totals = Partial<Record<string, Rollup>>;

export interface Derived {
  value: number | null;
  /** na when an input is missing, pending or zero-denominated. */
  status: 'ok' | 'na';
  reason?: string;
  /** Which denominator was used, for the chip ("by reach", "by views"). */
  basis?: string;
}

const na = (reason: string): Derived => ({ value: null, status: 'na', reason });

/** An input is usable when every included object has an ok value for it. */
function input(t: Totals, name: string): number | string {
  const r = t[name];
  if (!r || r.n_ok === 0 || r.value_sum === null) return `${name} not available`;
  if (r.n_pending > 0) return `${name} still settling`;
  if (r.n_na > 0) return `${name} not available for some objects`;
  return r.value_sum;
}

function ratio(t: Totals, num: string, den: string, mult = 1, basis?: string): Derived {
  const n = input(t, num);
  if (typeof n === 'string') return na(n);
  const d = input(t, den);
  if (typeof d === 'string') return na(d);
  if (d === 0) return na(`${den} is 0`);
  return { value: (n / d) * mult, status: 'ok', basis };
}

// name: [numerator, denominator, multiplier]
const RATIOS: Record<string, [string, string, number]> = {
  engagement_rate_reach: ['interactions_std', 'reach', 100],
  engagement_rate_views: ['interactions_std', 'views', 100],
  engagement_rate_followers: ['interactions_std', 'followers', 100],
  cpm: ['spend', 'impressions', 1000],
  cpc: ['spend', 'clicks', 1],
  cpv: ['spend', 'video_views', 1],
  frequency: ['impressions', 'reach', 1],
  conversion_rate: ['conversions', 'link_clicks', 1],
  cpa: ['spend', 'conversions', 1],
  roas: ['conversion_value', 'spend', 1],
  completion_rate: ['completions', 'views', 1],
  viewability: ['viewable_impressions', 'measurable_impressions', 1],
  delivery_rate: ['delivered', 'sends', 1],
  open_rate: ['unique_opens', 'delivered', 1],
  click_to_open_rate: ['unique_clicks', 'unique_opens', 1],
  bounce_rate: ['bounces', 'sends', 1],
  unsubscribe_rate: ['unfollows', 'delivered', 1],
};

export const DERIVED_NAMES = [...Object.keys(RATIOS), 'ctr', 'net_follows'] as const;

export function derive(name: string, t: Totals): Derived {
  if (name === 'ctr') {
    // Link clicks over impressions; over views when impressions are not available, and the basis says so.
    const byImpressions = ratio(t, 'link_clicks', 'impressions', 100, 'impressions');
    return byImpressions.status === 'ok' ? byImpressions : ratio(t, 'link_clicks', 'views', 100, 'views');
  }
  if (name === 'net_follows') {
    const f = input(t, 'follows');
    const u = input(t, 'unfollows');
    if (typeof f === 'string') return na(f);
    if (typeof u === 'string') return na(u);
    return { value: f - u, status: 'ok' };
  }
  const spec = RATIOS[name];
  if (!spec) throw new Error(`Unknown derived metric: ${name}`);
  return ratio(t, spec[0], spec[1], spec[2]);
}

/** Net follows for platforms without per-day follows: followers at the end minus at the start. */
export function netFollowsFromGauge(start: number | null, end: number | null): Derived {
  if (start === null || end === null) return na('followers not available');
  return { value: end - start, status: 'ok' };
}

/**
 * Engagement rate with the basis chosen by what exists: by reach first, by views as the fallback.
 * Series with different bases are never mixed, so the basis is returned with the value.
 */
export function engagementRate(t: Totals): Derived {
  const byReach = ratio(t, 'interactions_std', 'reach', 100, 'reach');
  return byReach.status === 'ok' ? byReach : ratio(t, 'interactions_std', 'views', 100, 'views');
}

/** interactions_std: likes + comments + shares + saves + reposts + quotes, counting the parts that are ok. */
export const INTERACTION_PARTS = ['likes', 'comments', 'shares', 'saves', 'reposts', 'quotes'] as const;

export function interactionsStd(parts: Partial<Record<(typeof INTERACTION_PARTS)[number], { value: number | null; availability: string }>>): Derived {
  let sum = 0;
  let any = false;
  for (const p of INTERACTION_PARTS) {
    const r = parts[p];
    if (r && r.availability === 'ok' && r.value !== null) { sum += r.value; any = true; }
  }
  return any ? { value: sum, status: 'ok' } : na('no interaction metric available');
}
