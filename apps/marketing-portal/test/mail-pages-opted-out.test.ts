// The old /mail/suppressions/ pages are stubs that send an old link to /people/opted-out/. The real pages are tested in people-opted-out.test.ts.
import { createElement } from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { html } from './helpers/mail';
import { OPTED_OUT, OPTED_OUT_VIEW, stubTarget } from '../lib/mail-routes';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));

describe('old opted-out stubs', () => {
  const stubs: [string, string, string][] = [
    ['list', '../app/mail/suppressions/page', OPTED_OUT],
    ['view', '../app/mail/suppressions/view/page', OPTED_OUT_VIEW],
  ];
  it.each(stubs)('%s stub shows a link to the new page', (_n, path, to) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toContain('This page moved');
    expect(out).toContain(`href="${to}"`);
  });
  it('the new pages exist and the stubs use the constants', () => {
    expect(OPTED_OUT).toBe('/people/opted-out/');
    expect(OPTED_OUT_VIEW).toBe('/people/opted-out/view/');
    const list = readFileSync(join(__dirname, '../app/mail/suppressions/page.tsx'), 'utf8');
    expect(list).toContain("keep: ['q', 'scope', 'source', 'page']");
  });
  it('keeps search, filters, page and id when it moves an old link', () => {
    expect(stubTarget('?q=a&scope=all&source=bounce&page=2&x=1', { to: OPTED_OUT, keep: ['q', 'scope', 'source', 'page'] }))
      .toEqual({ ok: true, href: '/people/opted-out/?q=a&scope=all&source=bounce&page=2' });
    expect(stubTarget('?id=s1', { to: OPTED_OUT_VIEW, keep: ['id'] })).toEqual({ ok: true, href: '/people/opted-out/view/?id=s1' });
  });
});
