// Owner: PR 8b (Reports). Today's values until then.
export const REPORTS = '/mail/reports/';
export const REPORT_VIEW = '/mail/reports/view/';
export const reportHref = (id: string) => `${REPORT_VIEW}?id=${encodeURIComponent(id)}`;
