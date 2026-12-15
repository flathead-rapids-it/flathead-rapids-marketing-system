// Owner: PR 8b (Reports). The list, its Problems tab and the per-email report.
export const REPORTS = '/mail/reports/';
export const REPORT_VIEW = '/mail/reports/view/';

export const REPORT_TABS = ['sent', 'problems'] as const;
export type ReportTab = (typeof REPORT_TABS)[number];
export const REPORT_VIEW_TABS = ['summary', 'people', 'links'] as const;
export type ReportViewTab = (typeof REPORT_VIEW_TABS)[number];

/** The reports list with its page state. Empty values are left out, so the plain list is `REPORTS`. */
export function reportsHref(s: { tab?: ReportTab | null; range?: string | null; kind?: string | null; q?: string | null; page?: number | null } = {}): string {
  const q = new URLSearchParams();
  if (s.tab && s.tab !== 'sent') q.set('tab', s.tab);
  if (s.range && s.range !== '30d') q.set('range', s.range);
  if (s.kind) q.set('kind', s.kind);
  if (s.q) q.set('q', s.q);
  if (s.page) q.set('page', String(s.page));
  const t = q.toString();
  return t ? `${REPORTS}?${t}` : REPORTS;
}

/** One email's report. `tab` and `status` (the people filter) are left out when they are the default. */
export function reportHref(id: string, s: { tab?: ReportViewTab | null; status?: string | null } = {}): string {
  const q = new URLSearchParams({ id });
  if (s.tab && s.tab !== 'summary') q.set('tab', s.tab);
  if (s.status) q.set('status', s.status);
  return `${REPORT_VIEW}?${q.toString()}`;
}
