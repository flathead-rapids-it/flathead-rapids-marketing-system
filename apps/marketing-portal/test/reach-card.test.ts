import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { KpiCard } from '../components/measure/parts';
import { reasonText, windowNote, type Card, type Scope } from '../lib/measure';

const ok = (value: number, as_of = '2026-12-09', basis = 'window_7d'): Scope => ({ value, availability: 'ok', n_ok: 1, n_na: 0, n_pending: 0, as_of, basis });
const none = (reason: string): Scope => ({ value: null, availability: 'na', n_ok: 0, n_na: 0, n_pending: 0, reason });
const card = (current: Scope, by_platform: Record<string, Scope>): Card => ({ metric: 'reach', label: 'Reach', unit: 'count', direction: 'up', current, previous: null, delta: null, sparkline: [], by_platform });

describe('reach card', () => {
  it('names the window and the last day of a whole-account number', () => {
    expect(windowNote(ok(200))).toBe('last 7 days, to Dec 9');
    expect(windowNote(ok(30, '2026-12-09', 'window_1d'))).toBe('one day, to Dec 9');
    expect(windowNote(ok(5, '2026-12-09', 'sum_of_items'))).toBe('');
  });

  it('with two channels shows one line each and no combined number, and says why', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: card({ ...none('by_platform'), n_ok: 2 }, { facebook: ok(90), instagram: ok(1234) }) }));
    expect(html).toContain('Facebook');
    expect(html).toContain('Instagram');
    expect(html).toContain('1,234');
    expect(html).toContain('last 7 days, to Dec 9');
    expect(html).toContain('one person can be on both');
    expect(html).not.toContain('1,324'); // 90 + 1234: never added
  });

  it('one channel shows its own number', () => {
    expect(renderToStaticMarkup(createElement(KpiCard, { card: card(ok(200), { instagram: ok(200) }) }))).toContain('200');
  });

  it('says in plain words why there is no number', () => {
    expect(reasonText('no_window')).toMatch(/7 days or 28 days/);
    expect(reasonText('no_permission')).toMatch(/page owner/);
    expect(renderToStaticMarkup(createElement(KpiCard, { card: card(none('no_window'), {}) }))).toContain('Pick 7 days or 28 days');
  });
});
