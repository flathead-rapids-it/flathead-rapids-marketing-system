import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Crumbs, notFoundFor } from '../components/measure/parts';

describe('I-5: Not found on Measure', () => {
  it('404, 400 and 403 give a screen with the full ID; other errors give null', () => {
    const id = '0192abcd-1111-2222-3333-444455556666';
    const nf = renderToStaticMarkup(notFoundFor('post', id, { status: 404 }) as never);
    expect(nf).toContain('We could not find this post');
    expect(nf).toContain(id);
    expect(nf).toContain('/measure/');
    expect(renderToStaticMarkup(notFoundFor('campaign', id, { status: 403 }) as never)).toContain('You do not have access to this campaign');
    expect(notFoundFor('post', id, { status: 500 })).toBeNull();
  });
});

describe('I-5: long last crumb wraps instead of widening the page', () => {
  it('has no single-line truncate on the last crumb', () => {
    const html = renderToStaticMarkup(createElement(Crumbs, { items: [{ label: 'All', href: '/measure/' }, { label: 'x'.repeat(300) }] }));
    expect(html).toContain('break-words');
    expect(html).toContain('min-w-0');
    expect(html).not.toMatch(/class="truncate font-medium/);
  });
});
