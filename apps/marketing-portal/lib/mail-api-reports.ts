// Helpers and calls for the Reports screens (PR 8b). A new file on purpose: lib/mail-api.ts has another owner.
// Pure helpers first (they test in node), then the two calls that mail-api.ts does not have.

import type { Api } from './api';
import { SEND_PAGE, SUPPRESSION_PAGE, type Kind, type RecipientRow, type ReportRow, type Send, type Suppression, mailApi } from './mail-api';
import { qs } from './people-api';
import { RANGES, isRangeKey, type RangeKey } from './mail-api-totals';
import { REPORT_TABS, REPORT_VIEW_TABS, type ReportTab, type ReportViewTab } from './mail-routes/reports';

export const SENT_PAGE = 50;
/** A recipient list the service allows in one call (`limit` up to 500). */
export const RECIPIENTS_MAX = 500;
/** The Problems tab reads at most this many pages of 50 blocked addresses. */
export const PROBLEM_PAGES = 5;
/** Sends younger than this are still collecting results, so a low delivered rate is not a problem yet (review note N5). */
export const YOUNG_MS = 60 * 60 * 1000;

export const parseReportTab = (v: string | null): ReportTab => ((REPORT_TABS as readonly string[]).includes(v ?? '') ? (v as ReportTab) : 'sent');
export const parseViewTab = (v: string | null): ReportViewTab => ((REPORT_VIEW_TABS as readonly string[]).includes(v ?? '') ? (v as ReportViewTab) : 'summary');
export const parseRange = (v: string | null): RangeKey => (isRangeKey(v) ? v : '30d');
export const parseKindParam = (v: string | null): Kind | null => (v === 'marketing' || v === 'guaranteed' ? v : null);

export const RANGE_LABEL: Record<RangeKey, string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '1y': 'Last year' };
export const RANGE_KEYS = Object.keys(RANGES) as RangeKey[];

/** True while a send started less than an hour ago (or has not started). Its numbers are still arriving. */
export function isYoung(startedAt: string | null, now: number = Date.now()): boolean {
  if (!startedAt) return true;
  const t = Date.parse(startedAt);
  return Number.isNaN(t) || now - t < YOUNG_MS;
}

/** The Sent list filters that the service does not have: kind and a name search, on the page that was loaded. */
export function filterSent(rows: ReportRow[], f: { kind: Kind | null; q: string | null }): ReportRow[] {
  const needle = (f.q ?? '').trim().toLowerCase();
  return rows.filter((r) => (!f.kind || r.type === f.kind) && (!needle || r.name.toLowerCase().includes(needle)));
}

/** A full page means there may be another one: no total comes back (review note N10). */
export const hasMore = (loaded: number, page: number = SENT_PAGE): boolean => loaded >= page;

/** Blocked addresses added on or after `fromDay` (a `YYYY-MM-DD`, UTC), newest first as the service sends them. */
export const problemSuppressions = (rows: Suppression[], fromDay: string): Suppression[] => rows.filter((s) => s.created_at.slice(0, 10) >= fromDay);

/** Drafts the sweeper sent back (design 6.2): a draft with an error text. */
export const returnedDrafts = (rows: Send[]): Send[] => rows.filter((s) => s.status === 'draft' && !!s.error);

/** The numbers of one email as the Summary tab shows them, from its report. Hard and soft are bounce kinds, not people. */
export const bounceSplit = (b: { permanent: number; soft_events: number }): string => `hard ${b.permanent}, soft ${b.soft_events}`;

/** Group names for the people filter: the statuses the recipients route accepts. */
export const PEOPLE_STATUSES = ['delivered', 'bounced', 'complained', 'skipped', 'failed', 'sent', 'pending', 'unknown', 'dry'] as const;
export const parsePeopleStatus = (v: string | null): string | null => ((PEOPLE_STATUSES as readonly string[]).includes(v ?? '') ? v : null);

export function reportsApi(shared: Pick<Api, 'request'>) {
  const base = mailApi(shared);
  const P = '/mail/v1';
  return {
    /** Up to 500 recipients of one send, optionally one status. The route has no search. */
    recipients: (id: string, status?: string | null) => shared.request<{ data: RecipientRow[] }>('GET', `${P}/sends/${encodeURIComponent(id)}/recipients${qs({ status, limit: RECIPIENTS_MAX })}`),
    /** Blocked addresses of the last `PROBLEM_PAGES` pages that are not older than `fromDay`. Stops at the first older page. */
    async problems(fromDay: string): Promise<{ rows: Suppression[]; capped: boolean }> {
      const rows: Suppression[] = [];
      for (let page = 0; page < PROBLEM_PAGES; page++) {
        const got = (await base.suppressions({ page })).data;
        const fresh = problemSuppressions(got, fromDay);
        rows.push(...fresh);
        if (fresh.length < got.length) return { rows, capped: false };
        if (got.length < SUPPRESSION_PAGE) return { rows, capped: false };
      }
      return { rows, capped: true };
    },
    /** Drafts that went back with an error. Reads the first three pages of drafts. */
    async returned(): Promise<Send[]> {
      const out: Send[] = [];
      for (let page = 0; page < 3; page++) {
        const got = (await base.sends({ status: 'draft', page })).data;
        out.push(...returnedDrafts(got));
        if (got.length < SEND_PAGE) break;
      }
      return out;
    },
  };
}
