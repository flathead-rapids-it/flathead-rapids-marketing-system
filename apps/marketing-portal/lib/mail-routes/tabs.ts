// The two tab strips. Hrefs come from the route constants, so a PR that flips a constant moves the tab with it.
// `under` lists every path prefix a tab owns, old and new, so the tab stays lit on a stub or a moved page.
import { EMAILS_LIST } from './emails-list';
import { OPTED_OUT } from './opted-out';
import { OVERVIEW } from './overview';
import { REPORTS } from './reports';
import { SETTINGS } from './settings';
import { TEMPLATES } from './templates';
import { GOTSPORT, GROUPS, IMPORT, PEOPLE, SEASONS, TEAMS } from './people';

export type AreaTab = { key: string; label: string; href: string; under: string[] };

export const MAIL_TABS: AreaTab[] = [
  { key: 'overview', label: 'Overview', href: OVERVIEW, under: [] },
  { key: 'emails', label: 'Emails', href: EMAILS_LIST, under: ['/mail/sends/', '/mail/emails/'] },
  { key: 'templates', label: 'Templates', href: TEMPLATES, under: ['/mail/templates/', '/mail/messages/'] },
  { key: 'reports', label: 'Reports', href: REPORTS, under: ['/mail/reports/'] },
  { key: 'settings', label: 'Settings', href: SETTINGS, under: ['/mail/settings/', '/mail/live-check/'] },
];

export const PEOPLE_TABS: AreaTab[] = [
  { key: 'people', label: 'People', href: PEOPLE, under: ['/people/'] },
  { key: 'teams', label: 'Teams', href: TEAMS, under: ['/people/teams/'] },
  { key: 'seasons', label: 'Seasons', href: SEASONS, under: ['/people/seasons/'] },
  { key: 'groups', label: 'Groups', href: GROUPS, under: ['/people/groups/'] },
  { key: 'import', label: 'Import', href: IMPORT, under: ['/people/import/'] },
  { key: 'gotsport', label: 'GotSport', href: GOTSPORT, under: ['/people/gotsport/'] },
  { key: 'opted-out', label: 'Opted out', href: OPTED_OUT, under: ['/people/opted-out/'] },
];

const norm = (p: string) => (p.endsWith('/') ? p : `${p}/`);

/** The tab a path belongs to, or null. The other tabs are checked first, then the first tab (its own page, and its `under` prefixes). */
export function activeTab(tabs: AreaTab[], path: string | null): AreaTab | null {
  if (!path) return null;
  const p = norm(path);
  const other = tabs.slice(1).find((t) => t.under.some((u) => p.startsWith(u)));
  if (other) return other;
  const first = tabs[0];
  return p === norm(first.href) || first.under.some((u) => p.startsWith(u)) ? first : null;
}

/** Which strip a path gets: Email pages, People pages, or none (a page that reuses PeoplePage elsewhere). */
export function areaOf(path: string | null): 'mail' | 'people' | null {
  if (!path) return null;
  if (/^\/mail(\/|$)/.test(path)) return 'mail';
  if (/^\/people(\/|$)/.test(path)) return 'people';
  return null;
}
