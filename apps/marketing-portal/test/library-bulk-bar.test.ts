import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BulkBar from '../components/BulkBar';
import { LibraryProvider } from '../components/LibraryContext';
import type { Asset, createApi } from '../lib/api';
import { whyDisabled } from '../lib/selection';

const api = {} as ReturnType<typeof createApi>;
const asset = (id: string) => ({ id, media_type: 'photo', mime_type: 'image/jpeg', original_name: `${id}.jpg`, title: null, tags: [] }) as unknown as Asset;
const ACTIONS = ['Add tags', 'Remove tags', 'Rating', 'Flag', 'Add to collection', 'Delete'];

function render(selected: string[] | undefined, canHide = true) {
  return renderToStaticMarkup(
    createElement(LibraryProvider, {
      initialSelected: selected,
      children: createElement(BulkBar, { assets: [asset('a'), asset('b')], api, canHide, hiddenView: false, onChanged: () => {} }),
    })
  );
}
/** The buttons inside the bar, as [label, disabled]. */
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((m) => [m[2], /\sdisabled=""/.test(m[1])] as const);

describe('the bulk bar after picking photos', () => {
  it('shows the count and every action, all turned on', () => {
    const html = render(['a', 'b']);
    expect(html).toContain('2 selected');
    const b = buttons(html);
    for (const name of ACTIONS) expect(b).toContainEqual([name, false]);
    expect(b).toContainEqual(['Clear', false]);
    expect(html).not.toContain('id="bulk-why"');
  });
  it('never renders as a bar with no actions: with nothing picked they show, turned off, with the reason', () => {
    const html = render([]);
    const b = buttons(html);
    for (const name of ACTIONS) expect(b).toContainEqual([name, true]);
    expect(html).toContain('Tap photos to pick them');
  });
  it('without the role, Delete stays visible, turned off, and says why', () => {
    const html = render(['a'], false);
    expect(buttons(html)).toContainEqual(['Delete', true]);
    expect(buttons(html)).toContainEqual(['Add tags', false]);
    expect(html).toContain('Delete needs the Marketing Manager role.');
  });
  it('sits above the phone tab bar, not under it', () => {
    const html = render(['a']);
    expect(html).toContain('bottom-[var(--tabbar-h)]');
    expect(html).toContain('md:bottom-0');
    // The tab bar is z-50; the bar must not be at bottom-0 on phones.
    expect(html).not.toMatch(/aria-label="Selected photos" class="fixed inset-x-0 bottom-0/);
  });
  it('renders nothing outside selection mode', () => expect(render(undefined)).toBe(''));
});

describe('whyDisabled', () => {
  it('busy wins, then nothing picked, then role', () => {
    expect(whyDisabled({ busy: true, count: 0, canHide: false })).toMatch(/Working/);
    expect(whyDisabled({ busy: false, count: 0, canHide: true })).toMatch(/Tap photos/);
    expect(whyDisabled({ busy: false, count: 2, canHide: false })).toMatch(/Marketing Manager/);
    expect(whyDisabled({ busy: false, count: 2, canHide: true })).toBeNull();
  });
});
