// Pure helpers for the Email Overview page (design 3.1 and 7.2). They test in node.
import type { ReportRow, Send } from './mail-api';
import { isRangeKey, type RangeKey, type Totals } from './mail-api-totals';

export const RANGE_KEYS = ['7d', '30d', '90d'] as const satisfies readonly RangeKey[];
export const RANGE_LABEL: Record<(typeof RANGE_KEYS)[number], string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' };
/** `?range=` with a default of 30 days. Anything else (including `1y`, which the Reports page owns) falls back to 30 days. */
export const parseRange = (v: string | null | undefined): (typeof RANGE_KEYS)[number] => (isRangeKey(v) && (RANGE_KEYS as readonly string[]).includes(v) ? (v as (typeof RANGE_KEYS)[number]) : '30d');

/** The date the tracking links went live (PR #312, applied 14 Dec 2026). The service does not report it. */
export const TRACKING_SINCE = '14 Dec 2026';

export const NEXT_UP = 3;
export const RECENT = 10;
export const FRESH_MS = 60 * 60 * 1000;

/** A send that started under an hour ago: delivery events are still arriving, so its low delivered number is not a problem. */
export const isFresh = (r: Pick<ReportRow, 'started_at'>, now: number): boolean => !!r.started_at && now - Date.parse(r.started_at) < FRESH_MS;

/** The newest emails that actually started (a scheduled or canceled-before-start email has no numbers), newest start first. */
export const startedRecent = <T extends Pick<ReportRow, 'started_at'>>(rows: T[], n = RECENT): T[] =>
  rows.filter((r) => !!r.started_at).sort((a, b) => Date.parse(b.started_at!) - Date.parse(a.started_at!)).slice(0, n);

/** A count read from one page: when the page is full the real number may be higher, so it says "50+". */
export const pageCount = (shown: number, pageSize: number): string => (shown >= pageSize ? `${shown}+` : String(shown));

/** The next scheduled emails, soonest first. */
export function comingUp(rows: Pick<Send, 'status' | 'scheduled_at' | 'id' | 'name'>[], n = NEXT_UP) {
  return rows
    .filter((s) => s.status === 'scheduled' && s.scheduled_at)
    .sort((a, b) => Date.parse(a.scheduled_at!) - Date.parse(b.scheduled_at!))
    .slice(0, n);
}

/** Drafts the sweeper sent back (they carry an error). */
export const returnedDrafts = <T extends Pick<Send, 'status' | 'error'>>(rows: T[]): T[] => rows.filter((s) => s.status === 'draft' && !!s.error);

/** A rate for a tile: a dash when nothing was mailed (the service gives null). The base is addresses mailed. */
export const rate = (x: number | null | undefined): string => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
export const num = (n: number): string => n.toLocaleString('en-US');

export type Tile = { key: string; label: string; value: string; note?: string };

/**
 * The tiles, in the design order: Delivered, Bounced, Complaints, Clicked, Opened (estimate), Opted out in this period.
 * Opened and Clicked are left out when tracking is off. A `partial` answer (the fallback) has only the first three.
 */
export function tiles(t: Pick<Totals, 'mailed' | 'delivered' | 'bounced' | 'complained' | 'clicked' | 'opened' | 'opted_out' | 'rates' | 'tracking_on'>, partial = false): Tile[] {
  const out: Tile[] = [
    { key: 'delivered', label: 'Delivered', value: num(t.delivered), note: rate(t.rates.delivered) },
    { key: 'bounced', label: 'Bounced', value: num(t.bounced), note: rate(t.rates.bounced) },
    { key: 'complained', label: 'Complaints', value: num(t.complained), note: rate(t.rates.complained) },
  ];
  if (partial) return out;
  if (t.tracking_on) {
    out.push({ key: 'clicked', label: 'Clicked', value: num(t.clicked), note: `of ${num(t.mailed)} addresses mailed` });
    out.push({ key: 'opened', label: 'Opened (estimate)', value: num(t.opened), note: `of ${num(t.mailed)} addresses mailed. Not reliable.` });
  }
  out.push({ key: 'opted_out', label: 'Opted out in this period', value: num(t.opted_out) });
  return out;
}

/** The three-tile fallback when the totals call fails: sums of the report rows (design 3.1). Rate base is the people mailed. */
export function fallbackTotals(rows: ReportRow[]): Pick<Totals, 'delivered' | 'bounced' | 'complained' | 'clicked' | 'opened' | 'opted_out' | 'rates' | 'tracking_on' | 'mailed'> {
  const sum = (f: (r: ReportRow) => number) => rows.reduce((n, r) => n + f(r), 0);
  const mailed = sum((r) => r.mailed);
  const div = (n: number) => (mailed ? n / mailed : null);
  const delivered = sum((r) => r.delivered); const bounced = sum((r) => r.bounced); const complained = sum((r) => r.complained);
  return { mailed, delivered, bounced, complained, clicked: 0, opened: 0, opted_out: 0, rates: { delivered: div(delivered), bounced: div(bounced), complained: div(complained) }, tracking_on: false };
}
