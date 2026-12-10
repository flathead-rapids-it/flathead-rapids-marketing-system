// Duplicate an objective (W-9). Pure plan first, calls after, so the rules test in node.
// A copy has the same name (plus " (copy)"), goal and KPIs, every post as a draft, dates shifted to a new start,
// no approval, no schedule. Photos and Reels are linked (same ids), never copied.

import type { Item, Kpi, Objective } from './objectives';

export interface DuplicatePlan {
  objective: { name: string; objective_type: string; goal_statement: string; start_date: string; end_date: string | null; kpis: object[] };
  items: { body: { kind: Item['kind']; channels: Item['channels']; caption: string; link_url?: string }; photos: string[]; reelRenderId: string | null }[];
}

const DAY = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Whole days from one YYYY-MM-DD to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

/** A YYYY-MM-DD moved by whole days. */
export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Problem with the new start date. Empty text = fine. */
export function duplicateProblem(start: string): string {
  return ISO.test(start) && !Number.isNaN(Date.parse(start)) ? '' : 'Pick a start date for the copy.';
}

/** What to create. Every date moves by the same number of days as the start date. */
export function planDuplicate(source: Objective, kpis: Kpi[], items: Item[], newStart: string): DuplicatePlan {
  const days = daysBetween(source.start_date, newStart);
  const suffix = ' (copy)';
  return {
    objective: {
      name: `${source.name.slice(0, 120 - suffix.length)}${suffix}`,
      objective_type: source.objective_type,
      goal_statement: source.goal_statement,
      start_date: newStart,
      end_date: source.end_date ? shiftDate(source.end_date, days) : null,
      kpis: [...kpis].sort((a, b) => a.position - b.position).map((k) => ({
        metric: k.metric, label: k.label, target_value: k.target_value, is_primary: k.is_primary, period: k.period,
        ...(k.target_by ? { target_by: shiftDate(k.target_by, days) } : {}),
      })),
    },
    items: items.map((i) => ({
      body: { kind: i.kind, channels: i.channels, caption: i.caption, ...(i.link_url ? { link_url: i.link_url } : {}) },
      photos: i.assets.map((a) => a.asset_variant_id),
      reelRenderId: i.reel?.render_id ?? null,
    })),
  };
}
