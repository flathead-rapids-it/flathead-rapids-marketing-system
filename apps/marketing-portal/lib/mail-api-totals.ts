// Totals for a period (PR 8a): the client of GET /mail/v1/reports/totals and the dated GET /mail/v1/reports/sends.
// A new file on purpose: lib/mail-api.ts has another owner. Overview (PR 3), Reports (PR 8b) and the calendar (PR 4) import from here.
// The service reads `from` and `to` as UTC days, both included. Use rangeDates() so every screen sends the same days.

import type { Api } from './api';
import type { ReportRow } from './mail-api';
import { qs } from './people-api';

const P = '/mail/v1';

export interface Totals {
  from: string; to: string;
  sends: number; mailed: number; delivered: number; bounced: number; complained: number;
  /** Recipients with at least one click or open in the period. Opens are an estimate. */
  clicked: number; opened: number; opted_out: number;
  rates: { delivered: number | null; bounced: number | null; complained: number | null };
  tracking_on: boolean;
}

/** The range choices of the screens (`?range=30d`). The service allows at most 366 days. */
export const RANGES = { '7d': 7, '30d': 30, '90d': 90, '1y': 366 } as const;
export type RangeKey = keyof typeof RANGES;
export const isRangeKey = (v: unknown): v is RangeKey => typeof v === 'string' && Object.prototype.hasOwnProperty.call(RANGES, v);

/** `to` is today and `from` is `days - 1` days earlier (so 30d is 30 days with today). Days are UTC, like the service. */
export function rangeDates(range: RangeKey, now: Date = new Date()): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (RANGES[range] - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function totalsApi(api: Pick<Api, 'request'>) {
  const r = api.request;
  return {
    /** No arguments: the service uses the last 30 days. */
    totals: (f: { from?: string; to?: string } = {}) => r<{ data: Totals }>('GET', `${P}/reports/totals${qs({ from: f.from, to: f.to })}`),
    /** Sends that started in the range, newest first (for the calendar and the Sent list). */
    reportSendsInRange: (f: { from?: string; to?: string; limit?: number; offset?: number } = {}) =>
      r<{ data: ReportRow[]; limit?: number; offset?: number }>('GET', `${P}/reports/sends${qs({ from: f.from, to: f.to, limit: f.limit ?? 50, offset: f.offset })}`),
  };
}
export type TotalsApi = ReturnType<typeof totalsApi>;
