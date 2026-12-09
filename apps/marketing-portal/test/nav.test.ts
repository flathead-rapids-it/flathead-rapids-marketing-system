import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isActive, navFor, splitNav } from '../lib/nav';
import { MoreSheet } from '../components/MobileNav';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...rest }, children),
}));

const labels = (items: { label: string }[]) => items.map((n) => n.label);

describe('navFor (who sees what)', () => {
  it('shows a marketing manager six pages, without Settings', () => {
    expect(labels(navFor(['marketing_manager']))).toEqual(['Moderation', 'Library', 'Reels', 'Objectives', 'Posts', 'Measure']);
  });
  it('shows an admin Settings as well', () => {
    expect(labels(navFor(['admin']))).toContain('Settings');
    expect(navFor(['admin'])).toHaveLength(7);
  });
  it('shows a volunteer the same as a manager (the Shell blocks them before the menu)', () => {
    expect(navFor(['volunteer'])).toEqual(navFor(['marketing_manager']));
  });
});

describe('splitNav (phone tabs)', () => {
  it('puts 4 pages in the bar and the rest under More', () => {
    const { tabs, more } = splitNav(navFor(['admin']));
    expect(labels(tabs)).toEqual(['Moderation', 'Library', 'Reels', 'Objectives']);
    expect(labels(more)).toEqual(['Posts', 'Measure', 'Settings']);
  });
  it('keeps a manager under More to Posts and Measure', () => {
    expect(labels(splitNav(navFor(['marketing_manager'])).more)).toEqual(['Posts', 'Measure']);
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
      renderToStaticMarkup(createElement(MoreSheet, { items, path: '/', name: 'A', onClose: () => {}, onSignOut: () => {}, waiting }));
    expect(html(7)).toContain('aria-label="Moderation, 7 waiting"');
    expect(html(7)).toContain('data-testid="nav-badge"');
    expect(html(0)).not.toContain('nav-badge');
    expect(html(null)).not.toContain('nav-badge');
  });
});
