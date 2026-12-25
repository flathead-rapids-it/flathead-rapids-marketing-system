import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CREDENTIALS_HREF, HOME_HREF, TODAY_HREF, isActive, moreCount, navBadges, navFor, splitNav } from '../lib/nav';
import { MoreSheet } from '../components/MobileNav';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...rest }, children),
}));

const labels = (items: { label: string }[]) => items.map((n) => n.label);

describe('navFor (who sees what)', () => {
  it('shows a marketing manager thirteen pages, without Settings', () => {
    expect(labels(navFor(['marketing_manager']))).toEqual(['Today', 'Moderation', 'Library', 'Reels', 'Objectives', 'Calendar', 'Approvals', 'Posts', 'Measure', 'Ads', 'Creatives', 'People', 'Email']);
  });
  it('shows an admin Settings as well', () => {
    expect(labels(navFor(['admin']))).toContain('Settings');
    expect(navFor(['admin'])).toHaveLength(15);
  });
  it('shows a volunteer the same as a manager (the Shell blocks them before the menu)', () => {
    expect(navFor(['volunteer'])).toEqual(navFor(['marketing_manager']));
  });
});

describe('splitNav (phone tabs)', () => {
  it('puts 4 pages in the bar and the rest under More', () => {
    const { tabs, more } = splitNav(navFor(['admin']));
    expect(labels(tabs)).toEqual(['Today', 'Moderation', 'Library', 'Reels']);
    expect(labels(more)).toEqual(['Objectives', 'Calendar', 'Approvals', 'Posts', 'Measure', 'Ads', 'Creatives', 'People', 'Email', 'Settings', 'Credentials']);
  });
  it('keeps People and Email under More for a manager, not in the bar', () => {
    expect(labels(splitNav(navFor(['marketing_manager'])).more)).toEqual(['Objectives', 'Calendar', 'Approvals', 'Posts', 'Measure', 'Ads', 'Creatives', 'People', 'Email']);
  });
  it('never has more than 5 bar slots (4 tabs plus More)', () => {
    expect(splitNav(navFor(['admin'])).tabs.length).toBeLessThanOrEqual(4);
  });
});

describe('isActive', () => {
  it('matches the page, with or without the trailing slash', () => {
    expect(isActive('/reels/', '/reels/')).toBe(true);
    expect(isActive('/reels', '/reels/')).toBe(true);
  });
  it('matches pages under it', () => {
    expect(isActive('/reels/new/', '/reels/')).toBe(true);
    expect(isActive('/measure/object/', '/measure/')).toBe(true);
  });
  it('does not match a name that only starts the same', () => {
    expect(isActive('/postscript/', '/posts/')).toBe(false);
    expect(isActive('/library/', '/reels/')).toBe(false);
    expect(isActive(null, '/reels/')).toBe(false);
  });
});

describe('<MoreSheet>', () => {
  const more = splitNav(navFor(['admin'])).more;
  const html = renderToStaticMarkup(createElement(MoreSheet, { items: more, path: '/measure/', name: 'Pat Example', onClose: () => undefined, onSignOut: () => undefined }));
  it('is a labelled modal dialog with each page as a link', () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="More"');
    for (const n of more) expect(html).toContain(`href="${n.href}"`);
  });
  it('marks only the current page', () => {
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>.*Measure/);
  });
  it('has a 48 px tall link rows, a close backdrop and Sign out', () => {
    expect(html).toContain('min-h-12');
    expect(html).toContain('aria-label="Close menu"');
    expect(html).toContain('Sign out');
    expect(html).toContain('Pat Example');
  });
});

describe('Moderation badge', () => {
  const { badgeText, badgeLabel } = jest.requireActual('../lib/nav');
  it('hides at 0, unknown and bad numbers', () => {
    for (const v of [0, -1, null, undefined, NaN]) expect(badgeText(v)).toBeNull();
    expect(badgeLabel('Moderation', 0)).toBeUndefined();
  });
  it('shows the number and caps at 99+', () => {
    expect(badgeText(5)).toBe('5');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
  });
  it('gives a spoken label', () => {
    expect(badgeLabel('Moderation', 5)).toBe('Moderation, 5 waiting');
    expect(badgeLabel('Moderation', 250)).toBe('Moderation, more than 99 waiting');
  });
  it('draws the badge in the More sheet only when there is a count', () => {
    const items = [{ href: '/moderation/', label: 'Moderation', icon: '⚑' }];
    const html = (waiting: number | null) =>
      renderToStaticMarkup(createElement(MoreSheet, { items, path: '/', name: 'A', onClose: () => {}, onSignOut: () => {}, badges: { '/moderation/': waiting } }));
    expect(html(7)).toContain('aria-label="Moderation, 7 waiting"');
    expect(html(7)).toContain('data-testid="nav-badge"');
    expect(html(0)).not.toContain('nav-badge');
    expect(html(null)).not.toContain('nav-badge');
  });
});

describe('navBadges', () => {
  const today = { needs_you: [{}, {}], pending_count: 4 };
  it('gives Today the needs-you count and admins the approval count', () => {
    expect(navBadges({ moderation: 3, today, admin: true })).toEqual({ '/moderation/': 3, '/today/': 2, '/approvals/': 4 });
  });
  it('hides the approval count from non-admins', () => {
    expect(navBadges({ moderation: null, today, admin: false })['/approvals/']).toBeNull();
  });
  it('shows no badges while Today is unknown', () => {
    const b = navBadges({ moderation: 0, today: null, admin: true });
    expect(b['/today/']).toBeNull();
    expect(b['/approvals/']).toBeNull();
  });
  it('sums the badges under More, ignoring bad numbers', () => {
    const more = splitNav(navFor(['admin'])).more;
    expect(moreCount(more, { '/approvals/': 4, '/posts/': 0, '/measure/': null })).toBe(4);
    expect(moreCount(more, { '/moderation/': 9 })).toBeNull();
    expect(moreCount(more, undefined)).toBeNull();
  });
  it('draws a badge on a Today link in the More sheet', () => {
    const items = [{ href: '/approvals/', label: 'Approvals', icon: '✓' }];
    const html = renderToStaticMarkup(createElement(MoreSheet, { items, path: '/', name: 'A', onClose: () => {}, onSignOut: () => {}, badges: { '/approvals/': 4 } }));
    expect(html).toContain('aria-label="Approvals, 4 waiting"');
  });
});

describe('home page', () => {
  it('is Today, and Moderation stays in the menu', () => {
    expect(HOME_HREF).toBe(TODAY_HREF);
    expect(HOME_HREF).toBe('/today/');
    const hrefs = navFor([]).map((n) => n.href);
    expect(hrefs[0]).toBe('/today/');
    expect(hrefs).toContain('/moderation/');
  });
  it('the root route sends people to the home page', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../app/page.tsx'), 'utf8') as string;
    expect(src).toContain('router.replace(HOME_HREF)');
    expect(src).not.toMatch(/replace\('\/moderation/);
  });
});

describe('Credentials link', () => {
  it('is in the menu for admins only, under More', () => {
    expect(labels(navFor(['admin']))).toContain('Credentials');
    expect(labels(navFor(['marketing_manager']))).not.toContain('Credentials');
    expect(labels(splitNav(navFor(['admin'])).more)).toContain('Credentials');
    expect(navFor(['admin']).find((n) => n.label === 'Credentials')?.href).toBe('/settings/credentials/');
  });
  it('sits above the upload switch on the Settings page, with no second link below', () => {
    const page = readFileSync(join(__dirname, '../app/settings/page.tsx'), 'utf8');
    expect(CREDENTIALS_HREF).toBe('/settings/credentials/');
    expect(page).toContain('Credentials for every channel');
    expect(page.indexOf('CREDENTIALS_HREF')).toBeGreaterThan(-1);
    expect(page.indexOf('Credentials for every channel')).toBeLessThan(page.indexOf('<UploadSwitch'));
    expect(page.match(/Credentials for every channel/g)).toHaveLength(1);
  });
});
