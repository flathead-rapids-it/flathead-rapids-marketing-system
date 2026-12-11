import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  addDays, ageText, isSettling, rangeSettling, barPct, breadcrumb, deltaChip, freshnessView, groupReadings, chartModel, periodLabel, pointState, loadPhase, trendBuildNote, measureHref, previousRange, qs, trapFocusIndex,
  rangeFor, reasonText, shown, shownScope, type Card, type Freshness, type Reading, type Scope,
} from '../lib/measure';
import { BarRows, Empty, KpiCard, Sparkline, TrendChart, Value } from '../components/measure/parts';

const scope = (o: Partial<Scope> = {}): Scope => ({ value: null, availability: 'na', n_ok: 0, n_na: 1, n_pending: 0, ...o });
const card = (o: Partial<Card> = {}): Card => ({
  metric: 'views', label: 'Views', unit: 'count', direction: 'up', current: scope({ reason: 'no_data' }), previous: null, delta: null, sparkline: [], by_platform: {}, ...o,
});

describe('shown: never 0 for a missing number', () => {
  it('shows a dash and a reason when the value is null', () => {
    expect(shown(null, 'count', 'ok', 'not_available')).toEqual({ text: '—', na: true, note: 'This platform does not report it.' });
  });
  it('shows a dash for na, restricted and pending, even if a value is sent', () => {
    for (const a of ['na', 'restricted', 'pending', 'error']) expect(shown(0, 'count', a).text).toBe('—');
  });
  it('keeps a real zero as 0', () => {
    expect(shown(0, 'count')).toEqual({ text: '0', na: false, note: null });
  });
  it('formats units', () => {
    expect(shown(1234, 'count').text).toBe('1,234');
    expect(shown(12500, 'count').text).toBe('13K');
    expect(shown(4.25, 'percent').text).toBe('4.3%');
    expect(shown(0.5, 'ratio').text).toBe('50%');
    expect(shown(90, 'seconds').text).toBe('1.5 min');
    expect(shown(12.5, 'currency', 'ok', null, 'USD').text).toBe('$12.50');
  });
  it('a scope with no ok data is a dash', () => {
    expect(shownScope(scope({ reason: 'no_data' }), 'count').text).toBe('—');
    expect(shownScope(null, 'count').text).toBe('—');
    expect(shownScope(scope({ reason: 'no_account_total' }), 'count').note).toMatch(/for each post, not for the whole page/);
    expect(shownScope(scope({ value: 7, availability: 'ok', n_ok: 1, n_na: 0 }), 'count').text).toBe('7');
  });
  it('explains pending, restricted and unknown reasons in words', () => {
    expect(reasonText(null, 'restricted')).toMatch(/5 or more people/);
    expect(reasonText('some_new_reason')).toBe('Some new reason.');
    expect(reasonText(null)).toBe('Not available.');
  });
});

describe('deltaChip', () => {
  it('is grey "No comparison" without a delta', () => {
    expect(deltaChip(null)).toEqual({ text: 'No comparison', tone: 'grey', arrow: '' });
  });
  it('uses the API tone (already flipped for cost)', () => {
    expect(deltaChip({ abs: 10, pct: 25, direction: 'up', tone: 'good' })).toEqual({ text: '25%', tone: 'good', arrow: '▲' });
    expect(deltaChip({ abs: 10, pct: 25, direction: 'up', tone: 'bad' })).toMatchObject({ tone: 'bad', arrow: '▲' });
    expect(deltaChip({ abs: -3, pct: -4.25, direction: 'down', tone: 'bad' })).toEqual({ text: '4.3%', tone: 'bad', arrow: '▼' });
  });
  it('handles a zero base and no change', () => {
    expect(deltaChip({ abs: 5, pct: null, direction: 'up', tone: 'good' }).text).toBe('5');
    expect(deltaChip({ abs: 0, pct: 0, direction: 'neutral', tone: 'neutral' }).text).toBe('No change');
  });
});

describe('ranges and links', () => {
  it('28 days ends today and starts 27 days before', () => {
    expect(rangeFor(28, '2026-12-04')).toEqual({ from: '2026-11-07', to: '2026-12-04' });
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('leaves empty values out of the query and encodes the rest', () => {
    expect(qs({ a: 'x y', b: '', c: null, d: undefined, e: 0 })).toBe('a=x%20y&e=0');
    expect(measureHref('object', { id: 'abc', platform: '' })).toBe('/measure/object/?id=abc');
    expect(measureHref('')).toBe('/measure/');
  });
  it('builds the breadcrumb with the platform and campaign', () => {
    const c = breadcrumb({ platform: 'instagram', campaign: { id: 'c1', name: 'Spring' }, object: 'Kickoff' }, { days: '7' });
    expect(c.map((x) => x.label)).toEqual(['Instagram', 'Spring', 'Kickoff']);
    expect(c[1].href).toBe('/measure/campaign/?days=7&id=c1');
    expect(c[2].href).toBeUndefined();
  });
});

describe('time words', () => {
  it('rounds ages', () => {
    expect(ageText(30)).toBe('1 min');
    expect(ageText(7200)).toBe('2 h');
    expect(ageText(3 * 86400)).toBe('3 d');
    expect(ageText(null)).toBe('');
  });
});

describe('freshnessView', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const acct = (o = {}) => ({ id: 'a', platform: 'instagram', display_name: null, status: 'active', last_ok_at: null, blocked_until: null, last_error: null, stalled: 0, settling: 0, ...o });
  const f = (o: Partial<Freshness> = {}): Freshness => ({ last_tick_at: '2026-12-04T11:46:00Z', stale: false, accounts: [acct()], ...o });
  it('says how long ago it updated', () => {
    expect(freshnessView(f(), 0, now)).toEqual({ line: 'Updated 14 min ago', banners: [] });
  });
  it('says so when nothing is connected or collected', () => {
    expect(freshnessView(f({ accounts: [] }), 0, now).line).toBe('No accounts connected yet.');
    expect(freshnessView(f({ last_tick_at: null }), 0, now).line).toBe('No numbers collected yet.');
  });
  it('warns about auth, stalled posts, stale data and settling posts', () => {
    const v = freshnessView(f({ stale: true, accounts: [acct({ status: 'needs_auth' }), acct({ platform: 'facebook', stalled: 2 })] }), 3, now);
    expect(v.banners.map((b) => b.text)).toEqual([
      'Instagram connection needs attention. Reconnect it, then numbers resume.',
      'Facebook: 2 posts are not updating. Open it and press Refresh.',
      'Numbers have not updated for over 26 hours.',
      'Numbers still settling for 3 posts. Meta can take up to 48 hours to finish counting.',
    ]);
  });
  it('tells how long a slow-down lasts', () => {
    const v = freshnessView(f({ accounts: [acct({ blocked_until: '2026-12-04T13:00:00Z' })] }), 0, now);
    expect(v.banners[0].text).toBe('Instagram asked us to slow down. Numbers resume in 1 h.');
  });
});

describe('loadPhase', () => {
  it('skeleton first, Wait after 3 s, error wins', () => {
    expect(loadPhase({ hasData: false, loading: true, error: null, slow: false })).toBe('skeleton');
    expect(loadPhase({ hasData: false, loading: true, error: null, slow: true })).toBe('wait');
    expect(loadPhase({ hasData: false, loading: false, error: 'x', slow: true })).toBe('error');
  });
  it('keeps old numbers on screen while reloading', () => {
    expect(loadPhase({ hasData: true, loading: true, error: null, slow: false })).toBe('refreshing');
    expect(loadPhase({ hasData: true, loading: true, error: null, slow: true })).toBe('refreshing_slow');
    expect(loadPhase({ hasData: true, loading: false, error: null, slow: false })).toBe('ready');
  });
});

describe('chart helpers', () => {
  const P = (period: string, value: number | null, extra: Record<string, unknown> = {}) => ({ period, value, ...extra });
  it('a day the platform could not give breaks the line; a day nobody read does not', () => {
    expect(pointState(P('a', 5))).toBe('ok');
    expect(pointState(P('a', null, { n_na: 1 }))).toBe('gap');
    expect(pointState(P('a', null, { na: true }))).toBe('gap');
    expect(pointState(P('a', null, { n_na: 0, n_ok: 0, n_pending: 0 }))).toBe('none');
    expect(pointState(undefined)).toBe('none');
    const m = chartModel([{ key: 'all', points: [P('1', 4), P('2', null), P('3', 6), P('4', null, { na: true }), P('5', 8)] }], undefined);
    expect(m.runs).toHaveLength(2); // days 1+3 are joined across day 2; day 4 splits off day 5
    expect(m.rows[0].run[m.runs[0].dataKey]).toBe(4);
    expect(m.rows[2].run[m.runs[0].dataKey]).toBe(6);
    expect(m.rows[3].info.all).toMatchObject({ value: null, state: 'gap' }); // never a 0
    expect(Object.values(m.rows[3].run)).toEqual([]);
    expect(m.rows[4].run[m.runs[1].dataKey]).toBe(8);
  });
  it('a lone number keeps its dot on a long chart; a dense line drops the dots', () => {
    const lone = chartModel([{ key: 'a', points: Array.from({ length: 60 }, (_, i) => P(String(i), i % 2 ? i : null, { na: true })) }], undefined);
    expect(lone.runs.every((r) => r.dots)).toBe(true);
    const dense = chartModel([{ key: 'a', points: Array.from({ length: 60 }, (_, i) => P(String(i), i + 1)) }], undefined);
    expect(dense.runs).toHaveLength(1);
    expect(dense.runs[0].dots).toBe(false);
    expect(chartModel([{ key: 'a', points: [P('1', 3)] }], undefined).runs[0].dots).toBe(true);
  });
  it('previous period gets its own runs; shading starts at the first settling period', () => {
    const cur = [{ key: 'all', points: [P('2026-12-01', 1), P('2026-12-02', 2), P('2026-12-03', 3), P('2026-12-04', 4)] }];
    const prev = [{ key: 'all', points: [P('2026-11-27', 4), P('2026-11-28', null, { na: true }), P('2026-11-29', 2), P('2026-11-30', 1)] }];
    const m = chartModel(cur, prev, 3);
    expect(m.runs.filter((r) => r.previous)).toHaveLength(2);
    expect(m.runs.filter((r) => !r.previous)).toHaveLength(1);
    expect(m.settleFrom).toBe('2026-12-02');
    expect(m.shadeFrom).toBe('2026-12-01'); // the shade starts at the last settled point so it has width
    expect(m.rows[1].info['prev:all'].period).toBe('2026-11-28');
    expect(chartModel(cur, undefined, 0).settleFrom).toBeNull();
    expect(chartModel([{ key: 'a', points: [P('x', 1)] }], undefined, 3).settleFrom).toBeNull();
  });
  it('labels a day as "Dec 5" and leaves other text alone', () => {
    expect(periodLabel('2026-12-05')).toBe('Dec 5');
    expect(periodLabel('3 h')).toBe('3 h');
  });
  it('says the trend is still building when under 7 days have numbers', () => {
    const pts = (v: (number | null)[]) => [{ points: v.map((value) => ({ value })) }];
    expect(trendBuildNote(pts([null, 3, null]))).toBe('Trend builds as days pass: 1 day with numbers so far.');
    expect(trendBuildNote(pts([1, 2, 3]))).toBe('Trend builds as days pass: 3 days with numbers so far.');
    expect(trendBuildNote(pts([null, null]))).toBeNull();
    expect(trendBuildNote(pts([1, 2, 3, 4, 5, 6, 7]))).toBeNull();
  });
  it('bars: nothing for a missing value, at least 2 percent for a real one', () => {
    expect(barPct(null, 10)).toBeNull();
    expect(barPct(0, 10)).toBe(2);
    expect(barPct(10, 10)).toBe(100);
  });
  it('groups readings by family and puts unknown families under More', () => {
    const r = (metric: string, family: string): Reading => ({ metric, label: metric, family, unit: 'count', value: 1, availability: 'ok', reason: null, quality: null, currency: null, fetched_at: '', age_s: 0 });
    expect(groupReadings([r('a', 'exposure'), r('b', 'weird'), r('c', 'engagement')]).map((g) => g.label)).toEqual(['Reach and views', 'Engagement', 'More']);
  });
});

describe('what the person sees', () => {
  it('a card with no data shows a dash, the reason and no comparison, never 0', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: card() }));
    expect(html).toContain('—');
    expect(html).toContain('No numbers yet.');
    expect(html).toContain('No comparison');
    expect(html).not.toMatch(/>0</);
  });
  it('a card with data shows the value and a delta', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: card({ current: scope({ value: 1200, availability: 'ok', n_ok: 2, n_na: 0 }), delta: { abs: 100, pct: 9.1, direction: 'up', tone: 'good' }, sparkline: [{ day: 'a', value: 1 }, { day: 'b', value: 2 }] }) }));
    expect(html).toContain('1,200');
    expect(html).toContain('▲ 9.1%');
  });
  it('a missing value says "Not available" to screen readers', () => {
    expect(renderToStaticMarkup(createElement(Value, { s: shown(null, 'count', 'na', 'not_available'), showNote: true }))).toContain('aria-label="Not available"');
  });
  it('the empty state names the next step', () => {
    expect(renderToStaticMarkup(createElement(Empty, { title: 'No numbers yet' }, 'The first ones appear about an hour after a post goes live.'))).toContain('about an hour');
  });
  it('bars with no number show a dash and no bar fill', () => {
    const html = renderToStaticMarkup(createElement(BarRows, { unit: 'count', rows: [{ key: 'facebook', label: 'Facebook', scope: scope() }] }));
    expect(html).toContain('—');
    expect(html).not.toContain('width:');
  });
  it('charts render with no data at a fixed height', () => {
    expect(renderToStaticMarkup(createElement(TrendChart, { series: [], unit: 'count' }))).toContain('No numbers in these days');
    expect(renderToStaticMarkup(createElement(Sparkline, { values: [] }))).toContain('No trend yet');
  });
});

describe('settling: any number under 72 hours old', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  it('a post is settling for 72 hours, then settled', () => {
    expect(isSettling('2026-12-04T10:00:00Z', now)).toBe(true);
    expect(isSettling('2026-12-01T12:01:00Z', now)).toBe(true);
    expect(isSettling('2026-12-01T12:00:00Z', now)).toBe(false);
    expect(isSettling('2026-11-01T00:00:00Z', now)).toBe(false);
  });
  it('a missing or bad date is not called settling', () => {
    expect(isSettling(null, now)).toBe(false);
    expect(isSettling('nope', now)).toBe(false);
  });
  it('a total up to a recent day is settling, up to an old day is not', () => {
    expect(rangeSettling('2026-12-04', now)).toBe(true);
    expect(rangeSettling('2026-12-02', now)).toBe(true);
    expect(rangeSettling('2026-11-30', now)).toBe(false);
    expect(rangeSettling(undefined, now)).toBe(false);
  });
  it('the card keeps one reserved line, with or without the word', () => {
    const c = card({ current: scope({ value: 5, availability: 'ok', n_ok: 1, n_na: 0 }) });
    const on = renderToStaticMarkup(createElement(KpiCard, { card: c, settling: true }));
    const off = renderToStaticMarkup(createElement(KpiCard, { card: c, settling: false }));
    expect(on).toContain('settling');
    expect(off).not.toContain('settling');
    expect(off).toContain('min-h-4');
    const missing = renderToStaticMarkup(createElement(KpiCard, { card: card(), settling: true }));
    expect(missing).not.toContain('settling');
  });
});

describe('M11: focus trap, previous period, compare line', () => {
  it('Tab and Shift+Tab wrap inside the sheet', () => {
    expect(trapFocusIndex(3, 2, false)).toBe(0);
    expect(trapFocusIndex(3, 0, true)).toBe(2);
    expect(trapFocusIndex(3, 1, false)).toBe(2);
    expect(trapFocusIndex(3, -1, false)).toBe(0);
    expect(trapFocusIndex(3, -1, true)).toBe(2);
    expect(trapFocusIndex(1, 0, false)).toBe(0);
    expect(trapFocusIndex(0, -1, false)).toBe(-1);
  });
  it('previous range has the same length and ends the day before', () => {
    expect(previousRange({ from: '2026-12-02', to: '2026-12-04' })).toEqual({ from: '2026-11-29', to: '2026-12-01' });
    expect(previousRange({ from: '2026-12-04', to: '2026-12-04' })).toEqual({ from: '2026-12-03', to: '2026-12-03' });
  });
});
