import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import IdChip from '../components/IdChip';
import CopyLink from '../components/CopyLink';
import NotFound from '../components/NotFound';

const FULL = '0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b';

describe('IdChip', () => {
  const html = renderToStaticMarkup(createElement(IdChip, { id: FULL, label: 'Asset ID' }));
  it('shows the short id and keeps the full id in title and name', () => {
    expect(html).toContain('3E4F5A6B');
    expect(html).toContain(`title="${FULL}"`);
    expect(html).toContain(`aria-label="Copy Asset ID ${FULL}"`);
  });
  it('is a 44 px button with a polite live region', () => {
    expect(html).toContain('min-h-11');
    expect(html).toContain('aria-live="polite"');
  });
});

describe('CopyLink', () => {
  it('renders a button with its label', () => {
    const html = renderToStaticMarkup(createElement(CopyLink, { params: { asset: 'a1' } }));
    expect(html).toContain('Copy link');
    expect(html).toContain('aria-live="polite"');
  });
});

describe('NotFound', () => {
  const base = { what: 'asset', id: FULL, backHref: '/library/', backLabel: 'Back to Library' };
  it('says not found, shows the whole id and links back', () => {
    const html = renderToStaticMarkup(createElement(NotFound, base));
    expect(html).toContain('We could not find this asset');
    expect(html).toContain(FULL.toUpperCase());
    expect(html).toContain('href="/library/"');
    expect(html).toContain('Back to Library');
  });
  it('uses different words for forbidden', () => {
    const html = renderToStaticMarkup(createElement(NotFound, { ...base, kind: 'forbidden' }));
    expect(html).toContain('You do not have access to this asset');
  });
});
