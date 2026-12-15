// Owner: PR 4 (Emails list and calendar).
import type { StubSpec } from './stub';

/** The list of emails (sends). */
export const EMAILS_LIST = '/mail/emails/';
/** The calendar is a view of the list page (`?view=calendar`). A constant must be a page, so it is the same path. */
export const EMAIL_CALENDAR = '/mail/emails/';

/** The old `/mail/sends/` page: where it goes (design section 11). An unknown `status` stays on the stub and says so. */
export const SENDS_STUB: StubSpec = {
  to: EMAILS_LIST, keep: ['page'],
  values: { status: { to: 'tab', map: { draft: 'drafts', scheduled: 'scheduled', sent: 'sent' } } },
};

export const EMAIL_TABS = ['all', 'drafts', 'scheduled', 'sent'] as const;
export type EmailTab = (typeof EMAIL_TABS)[number];

/** The list address with its page state. Empty values are left out, so the plain list is `EMAILS_LIST`. */
export function emailsHref(s: { tab?: EmailTab | null; view?: 'list' | 'calendar' | null; month?: string | null; day?: string | null } = {}): string {
  const q = new URLSearchParams();
  if (s.tab && s.tab !== 'all') q.set('tab', s.tab);
  if (s.view === 'calendar') q.set('view', 'calendar');
  if (s.month) q.set('month', s.month);
  if (s.day) q.set('day', s.day);
  const t = q.toString();
  return t ? `${EMAILS_LIST}?${t}` : EMAILS_LIST;
}
