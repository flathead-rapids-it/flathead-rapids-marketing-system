import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BusyButton, primary, secondary, danger } from '../components/ui';
import ActionBar from '../components/ActionBar';
import { firstReason, primaryState } from '../lib/actionBar';
import { revealSection, scrollBehavior } from '../lib/scroll';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('button styles', () => {
  it('share one base: 44 px, same disabled look', () => {
    for (const c of [primary, secondary, danger]) {
      expect(c).toContain('min-h-11');
      expect(c).toContain('disabled:opacity-50');
      expect(c).toContain('focus-visible:outline-2');
    }
  });
});

describe('BusyButton', () => {
  it('idle: enabled, no aria-busy', () => {
    const h = html(createElement(BusyButton, { onClick: () => {} }, 'Make'));
    expect(h).not.toContain('aria-busy');
    expect(h).not.toContain('disabled=""');
    expect(h).toContain('type="button"');
  });
  it('busy: disabled, aria-busy, spinner, label kept for width', () => {
    const h = html(createElement(BusyButton, { busy: true, busyLabel: 'Making…' }, 'Make the Reel'));
    expect(h).toContain('aria-busy="true"');
    expect(h).toContain('disabled=""');
    expect(h).toContain('animate-spin');
    expect(h).toContain('Make the Reel');
    expect(h).toContain('Making…');
  });
  it('busy without busyLabel keeps the name readable', () => {
    const h = html(createElement(BusyButton, { busy: true }, 'Delete'));
    expect(h).toContain('opacity-0');
    expect(h).toContain('Delete');
  });
  it('variant danger', () => {
    expect(html(createElement(BusyButton, { variant: 'danger' }, 'x'))).toContain('bg-red-700');
  });
});

describe('disabled reason', () => {
  it('picks the first failing check', () => {
    expect(firstReason([[false, 'a'], [true, 'b'], [true, 'c']])).toBe('b');
    expect(firstReason([[false, 'a']])).toBeNull();
  });
  it('busy gives no reason, disabled with reason does', () => {
    expect(primaryState({ busy: true, disabled: true, reason: 'x' })).toEqual({ busy: true, disabled: true, reason: null });
    expect(primaryState({ disabled: true, reason: 'x' })).toEqual({ busy: false, disabled: true, reason: 'x' });
    expect(primaryState({})).toEqual({ busy: false, disabled: false, reason: null });
  });
});

describe('ActionBar', () => {
  it('keeps Back left and primary right, sticky above the tabs', () => {
    const h = html(createElement(ActionBar, { back: { onClick: () => {} }, primary: { label: 'Next', onClick: () => {} } }));
    expect(h.indexOf('Back')).toBeLessThan(h.indexOf('Next'));
    expect(h).toContain('sticky bottom-[var(--bar-bottom,var(--tabbar-h))]');
    expect(h).toContain('md:bottom-0');
  });
  it('shows the reason and links it to the disabled button', () => {
    const h = html(createElement(ActionBar, { primary: { label: 'Next', onClick: () => {}, disabled: true, reason: 'Pick a song.' } }));
    expect(h).toContain('Pick a song.');
    expect(h).toContain('aria-describedby="action-bar-reason"');
    expect(h).toContain('id="action-bar-reason"');
  });
  it('busy primary shows no reason', () => {
    const h = html(createElement(ActionBar, { primary: { label: 'Next', onClick: () => {}, busy: true, busyLabel: 'Working…', disabled: true, reason: 'Pick a song.' } }));
    expect(h).not.toContain('Pick a song.');
    expect(h).toContain('aria-busy="true"');
  });
  it('keeps the Back slot with no back button', () => {
    expect(html(createElement(ActionBar, { primary: { label: 'Go', onClick: () => {} } }))).toContain('<span aria-hidden="true">');
  });
});

describe('revealSection', () => {
  const fake = (over: Record<string, unknown> = {}) => {
    const calls: unknown[] = [];
    const attrs: Record<string, string> = {};
    const el = {
      scrollIntoView: (o: unknown) => calls.push(['scroll', o]),
      focus: (o: unknown) => calls.push(['focus', o]),
      hasAttribute: (n: string) => n in attrs,
      setAttribute: (n: string, v: string) => { attrs[n] = v; },
      matches: () => false,
      ...over,
    };
    return { el: el as unknown as HTMLElement, calls, attrs };
  };
  const setMotion = (reduce: boolean) => {
    (globalThis as { window?: unknown }).window = { matchMedia: () => ({ matches: reduce }) };
  };
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('scrolls smoothly and moves focus without a second scroll', () => {
    setMotion(false);
    const { el, calls, attrs } = fake();
    revealSection(el);
    expect(calls).toEqual([['scroll', { behavior: 'smooth', block: 'nearest' }], ['focus', { preventScroll: true }]]);
    expect(attrs.tabindex).toBe('-1');
  });
  it('respects reduced motion', () => {
    setMotion(true);
    expect(scrollBehavior()).toBe('auto');
    const { el, calls } = fake();
    revealSection(el, { focus: false, block: 'start' });
    expect(calls).toEqual([['scroll', { behavior: 'auto', block: 'start' }]]);
  });
  it('ignores null', () => {
    expect(() => revealSection(null)).not.toThrow();
  });
});
