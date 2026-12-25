// The portal's menu: who sees what, and which items sit in the phone's bottom bar.

export type NavItem = {
  href: string;
  label: string;
  icon: string;
  /** In the phone's bottom bar. The rest go under More. Keep this to 4: with More that makes 5 tabs. */
  primary?: boolean;
  /** Admins only. Everyone who can open the portal (marketing_manager, admin) sees the others. */
  adminOnly?: boolean;
};

export const TODAY_HREF = '/today/';
export const APPROVALS_HREF = '/approvals/';
/** Where "/" goes, and where the logo links: Today. */
export const HOME_HREF = TODAY_HREF;
export const CREDENTIALS_HREF = '/settings/credentials/';

// Today is first (UX plan Q4) and is the home page (app/page.tsx). Moderation stays a phone tab with its badge.
// Phone bar: Today, Moderation, Library, Reels. Objectives moved under More to keep 4 tabs.
export const NAV: NavItem[] = [
  { href: TODAY_HREF, label: 'Today', icon: '◉', primary: true },
  { href: '/moderation/', label: 'Moderation', icon: '⚑', primary: true },
  { href: '/library/', label: 'Library', icon: '▦', primary: true },
  { href: '/reels/', label: 'Reels', icon: '▶', primary: true },
  { href: '/objectives/', label: 'Objectives', icon: '◎' },
  { href: '/calendar/', label: 'Calendar', icon: '▤' },
  { href: APPROVALS_HREF, label: 'Approvals', icon: '✓' },
  { href: '/posts/', label: 'Posts', icon: '☰' },
  { href: '/measure/', label: 'Measure', icon: '◔' },
  // Ads and Creatives (marketing managers and admins, like every item; the Shell lets in no one else). Under More on the phone.
  { href: '/ads/', label: 'Ads', icon: '◈' },
  { href: '/creatives/', label: 'Creatives', icon: '◇' },
  // Email module (M8). Under More on the phone. The Shell lets in marketing managers and admins only, so nobody else sees them.
  { href: '/people/', label: 'People', icon: '☺' },
  { href: '/mail/', label: 'Email', icon: '✉' },
  { href: '/settings/', label: 'Settings', icon: '⚙', adminOnly: true },
  // Ad channel credentials. Admins only, like Settings (the page checks the admin role again). Under More on the phone.
  { href: CREDENTIALS_HREF, label: 'Credentials', icon: '⚿', adminOnly: true },
];

/** The items this person sees, in menu order. */
export function navFor(roles: string[]): NavItem[] {
  const admin = roles.includes('admin');
  return NAV.filter((n) => !n.adminOnly || admin);
}

/** Bottom bar items and the More list. When nothing needs the More list, everything is a tab. */
export function splitNav(items: NavItem[]): { tabs: NavItem[]; more: NavItem[] } {
  const more = items.filter((n) => !n.primary);
  return more.length === 0 ? { tabs: items, more } : { tabs: items.filter((n) => n.primary), more };
}

/** The page whose menu item shows how many things wait. */
export const MODERATION_HREF = '/moderation/';

/** Counts by menu href. Missing or null = no badge. */
export type Badges = Record<string, number | null | undefined>;

/**
 * What the menu badges show, from the Today view and the Moderation count. Pure so it tests in node.
 * Today: posts that need a person (failed, unknown, held). Approvals: posts waiting for approval, admins only
 * (others cannot act on them, so a badge would be noise).
 */
export function navBadges(opts: { moderation: number | null; today: { needs_you: unknown[]; pending_count: number } | null; admin: boolean }): Badges {
  const { moderation, today, admin } = opts;
  return {
    [MODERATION_HREF]: moderation,
    [TODAY_HREF]: today && Array.isArray(today.needs_you) ? today.needs_you.length : null,
    [APPROVALS_HREF]: admin && today && typeof today.pending_count === 'number' ? today.pending_count : null,
  };
}

/** Sum of the badges of the items under More, for the More tab. Null when none. */
export function moreCount(more: NavItem[], badges: Badges | undefined): number | null {
  const n = more.reduce((a, i) => a + (badgeText(badges?.[i.href]) ? Math.floor(badges?.[i.href] as number) : 0), 0);
  return n > 0 ? n : null;
}

/** Badge text: nothing for 0, unknown (null) or bad numbers; "99+" above 99. */
export function badgeText(count: number | null | undefined): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) return null;
  return count > 99 ? '99+' : String(Math.floor(count));
}

/** Link label for screen readers, e.g. "Moderation, 5 waiting". Undefined when there is no badge. */
export function badgeLabel(label: string, count: number | null | undefined): string | undefined {
  const t = badgeText(count);
  return t ? `${label}, ${t === '99+' ? 'more than 99' : t} waiting` : undefined;
}

/** True on the item's own page and on pages under it (/reels/new/ counts for Reels). */
export function isActive(path: string | null, href: string): boolean {
  if (!path) return false;
  const base = href.replace(/\/$/, '');
  return path === base || path.startsWith(`${base}/`);
}

/** Set on <html> while a full-screen phone editor (the Reel timing step) is open: globals.css then hides the bottom tab bar. */
export const EDITOR_ATTR = 'data-editor';

/** Turns the phone editor mode on or off. Safe to call on the server (does nothing). */
export function setEditorMode(on: boolean, root: { toggleAttribute: (name: string, force: boolean) => void } | null = typeof document === 'undefined' ? null : document.documentElement): void {
  root?.toggleAttribute(EDITOR_ATTR, on);
}
