import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addDays, chartModel, compareLine, compareValue, parseCompare, pctChange, previousRange, rangeText, yearAgo, yoyRange, type Card, type Scope } from '../lib/measure';
import { CompareCaption, CompareToggles, KpiCard } from '../components/measure/parts';

const days = (r: { from: string; to: string }) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
const scope = (o: Partial<Scope> = {}): Scope => ({ value: null, availability: 'na', n_ok: 0, n_na: 1, n_pending: 0, ...o });
const ok = (value: number): Scope => scope({ value, availability: 'ok', n_ok: 1, n_na: 0 });

describe('yearAgo', () => {
  it('moves back one year and keeps month and day', () => {
    expect(yearAgo('2026-12-11')).toBe('2025-12-11');
    expect(yearAgo('2026-01-01')).toBe('2025-01-01');
    expect(yearAgo('2026-03-31')).toBe('2025-03-31');
  });
  it('29 February becomes 28 February', () => {
    expect(yearAgo('2024-02-29')).toBe('2023-02-28');
    expect(yearAgo('2028-02-29')).toBe('2027-02-28');
  });
  it('a date after a leap day keeps its date', () => {
    expect(yearAgo('2025-03-01')).toBe('2024-03-01');
    expect(yearAgo('2024-03-01')).toBe('2023-03-01');
  });
});

describe('yoyRange and previousRange', () => {
  it.each([1, 7, 28, 30, 90])('N = %i keeps the same number of days, also across leap days and month ends', (n) => {
    for (const to of ['2026-12-11', '2026-03-01', '2024-03-01', '2024-02-29', '2025-02-28', '2026-01-31', '2026-02-28']) {
      const r = { from: addDays(to, -(n - 1)), to };
      const y = yoyRange(r);
      expect(days(y)).toBe(n);
      expect(y.from).toBe(yearAgo(r.from));
      const p = previousRange(r);
      expect(days(p)).toBe(n);
      expect(p.to).toBe(addDays(r.from, -1));
    }
  });
  it('month ends line up with the month ends a year back', () => {
    expect(yoyRange({ from: '2026-12-01', to: '2026-12-31' })).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(yoyRange({ from: '2026-02-01', to: '2026-02-28' })).toEqual({ from: '2025-02-01', to: '2025-02-28' });
  });
  it('a range that holds 29 February keeps its length', () => {
    expect(yoyRange({ from: '2024-02-23', to: '2024-03-02' })).toEqual({ from: '2023-02-23', to: '2023-03-03' });
    expect(yoyRange({ from: '2024-02-29', to: '2024-02-29' })).toEqual({ from: '2023-02-28', to: '2023-02-28' });
  });
  it('7 days to Dec 11, 2026 compares with Dec 5 to Dec 11, 2025 and Nov 28 to Dec 4, 2026', () => {
    const r = { from: '2026-12-05', to: '2026-12-11' };
    expect(yoyRange(r)).toEqual({ from: '2025-12-05', to: '2025-12-11' });
    expect(previousRange(r)).toEqual({ from: '2026-11-28', to: '2026-12-04' });
  });
});

describe('pctChange', () => {
  it('is the change over the base', () => {
    expect(pctChange(120, 100)).toBe(20);
    expect(pctChange(50, 100)).toBe(-50);
    expect(pctChange(5, -10)).toBe(150);
  });
  it('is null for a zero or missing base or current, never a made-up number', () => {
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(5, null)).toBeNull();
    expect(pctChange(null, 5)).toBeNull();
    expect(pctChange(undefined, undefined)).toBeNull();
    expect(pctChange(Number.NaN, 5)).toBeNull();
  });
  it('0 now against a real base is -100%, not missing', () => {
    expect(pctChange(0, 40)).toBe(-100);
  });
});

describe('compare choice in the URL', () => {
  it('nothing in the URL means both; none means neither; lists pick', () => {
    expect(parseCompare(null)).toEqual({ prev: true, yoy: true });
    expect(parseCompare('none')).toEqual({ prev: false, yoy: false });
    expect(parseCompare('prev')).toEqual({ prev: true, yoy: false });
    expect(parseCompare('yoy')).toEqual({ prev: false, yoy: true });
    expect(parseCompare('yoy,prev')).toEqual({ prev: true, yoy: true });
    expect(parseCompare('junk')).toEqual({ prev: true, yoy: true });
  });
  it('writes the choice back out', () => {
    for (const v of ['prev,yoy', 'prev', 'yoy', 'none']) expect(compareValue(parseCompare(v))).toBe(v);
  });
});

describe('compareLine', () => {
  const base = { metric: 'views', unit: 'count' as const };
  const card = (o: Partial<Card>) => ({ ...base, current: ok(120), previous: null, yoy: null, delta: null, yoy_delta: null, ...o });
  const range = { from: '2025-12-05', to: '2025-12-11' };

  it('shows the older number, the change in numbers and percent, and a word', () => {
    const l = compareLine('yoy', card({ yoy: ok(100), yoy_delta: { abs: 20, pct: 20, direction: 'up', tone: 'good' } }), range, '2025-01-13');
    expect(l.value.text).toBe('100');
    expect(l.change).toEqual({ arrow: '▲', text: '+20', pct: '+20.0%'.replace('.0', ''), tone: 'good', word: 'better' });
  });
  it('a rise that is bad (cost) is red and says worse; a fall that is good is green and says better', () => {
    const up = compareLine('prev', card({ previous: ok(10), delta: { abs: 5, pct: 50, direction: 'up', tone: 'bad' }, current: ok(15) }), null);
    expect(up.change).toMatchObject({ arrow: '▲', tone: 'bad', word: 'worse' });
    const down = compareLine('prev', card({ previous: ok(15), delta: { abs: -5, pct: -33.3, direction: 'down', tone: 'good' }, current: ok(10) }), null);
    expect(down.change).toMatchObject({ arrow: '▼', text: '−5', tone: 'good', word: 'better' });
  });
  it('no change says so', () => {
    const l = compareLine('prev', card({ previous: ok(120), delta: { abs: 0, pct: 0, direction: 'neutral', tone: 'neutral' } }), null);
    expect(l.change).toMatchObject({ arrow: '=', word: 'no change', pct: '0.0%' });
  });
  it('a base of 0 gives a dash for the percent but keeps the change in numbers', () => {
    const l = compareLine('yoy', card({ yoy: ok(0), yoy_delta: { abs: 120, pct: null, direction: 'up', tone: 'good' } }), range, '2025-01-13');
    expect(l.value.text).toBe('0');
    expect(l.change).toMatchObject({ text: '+120', pct: '—' });
  });
  it('before tracking began: a dash and the day tracking began, no change, never 0', () => {
    const l = compareLine('yoy', card({ yoy: scope({ reason: 'no_data' }) }), { from: '2025-11-30', to: '2025-12-06' }, '2026-12-01');
    expect(l.value).toEqual({ text: '—', na: true, note: 'No data a year ago. Tracking began Dec 1, 2026.' });
    expect(l.change).toBeNull();
  });
  it('tracking had begun but that year has no numbers: a dash and a plain reason', () => {
    const l = compareLine('yoy', card({ yoy: scope({ reason: 'no_data' }) }), range, '2025-01-13');
    expect(l.value).toMatchObject({ text: '—', na: true, note: 'No numbers for the same days last year.' });
    expect(l.change).toBeNull();
  });
  it('a platform reason is kept (this platform does not report it)', () => {
    const l = compareLine('prev', card({ previous: scope({ reason: 'not_available' }) }), null);
    expect(l.value).toMatchObject({ text: '—', note: 'This platform does not report it.' });
  });
  it('a missing older scope is a dash, not 0', () => {
    expect(compareLine('prev', card({ previous: null }), null).value).toMatchObject({ text: '—', na: true });
    expect(compareLine('yoy', card({ yoy: undefined }), range, null).value).toMatchObject({ text: '—', na: true });
  });
  it('rates change in points', () => {
    const l = compareLine('prev', { ...card({ unit: 'ratio', current: ok(0.05), previous: ok(0.04), delta: { abs: 0.01, pct: 25, direction: 'up', tone: 'good' } }) }, null);
    expect(l.change).toMatchObject({ text: '+1.0 pts', pct: '+25%' });
  });
});

describe('what the person sees', () => {
  const cardOf = (o: Partial<Card> = {}): Card => ({
    metric: 'views', label: 'Views', unit: 'count', direction: 'up', current: ok(120), previous: ok(100), delta: { abs: 20, pct: 20, direction: 'up', tone: 'good' },
    sparkline: [], by_platform: {}, yoy: scope({ reason: 'no_data' }), yoy_delta: null, ...o,
  });
  const range = { from: '2026-12-05', to: '2026-12-11' };

  it('a card shows both lines, with a word next to the arrow and a reason for the dash', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: cardOf(), compare: { prev: true, yoy: true }, range, firstDay: '2026-12-20' }));
    expect(html).toContain('Days before');
    expect(html).toContain('better');
    expect(html).toContain('Last year');
    expect(html).toContain('No data a year ago. Tracking began Dec 20, 2026.');
    expect(html).not.toMatch(/>0</);
  });
  it('only the chosen lines show', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: cardOf(), compare: { prev: false, yoy: true }, range }));
    expect(html).not.toContain('Days before');
    expect(html).toContain('Last year');
  });
  it('a card with no number says there is nothing to compare', () => {
    const html = renderToStaticMarkup(createElement(KpiCard, { card: cardOf({ current: scope({ reason: 'no_data' }) }), compare: { prev: true, yoy: true }, range }));
    expect(html).toContain('No comparison');
  });
  it('the caption names the exact days', () => {
    const html = renderToStaticMarkup(createElement(CompareCaption, { range, compare: { prev: true, yoy: true } }));
    expect(html).toContain('Dec 5 to Dec 11, 2026');
    expect(html).toContain('Nov 28 to Dec 4, 2026');
    expect(html).toContain('Dec 5 to Dec 11, 2025');
    expect(renderToStaticMarkup(createElement(CompareCaption, { range, compare: { prev: false, yoy: false } }))).toBe('');
  });
  it('the two check boxes are at least 44 px high', () => {
    const html = renderToStaticMarkup(createElement(CompareToggles, { compare: { prev: true, yoy: false }, onChange: () => {} }));
    expect(html.match(/min-h-11/g)).toHaveLength(2);
    expect(html).toContain('Same days last year');
  });
  it('rangeText', () => {
    expect(rangeText({ from: '2026-12-31', to: '2027-01-02' })).toBe('Dec 31, 2026 to Jan 2, 2027');
    expect(rangeText({ from: '2026-12-05', to: '2026-12-05' })).toBe('Dec 5, 2026');
  });
});

describe('chartModel with a year-ago line', () => {
  it('draws it as its own run, marked yoy, aligned by position', () => {
    const line = (k: string, vals: (number | null)[]) => ({ key: k, points: vals.map((value, i) => ({ period: `p${i}`, value })) });
    const m = chartModel([line('all', [1, 2, 3])], [line('all', [4, 5, 6])], 0, 45, [line('all', [7, null, 9])]);
    expect(m.runs.filter((r) => r.yoy)).toHaveLength(1);
    expect(m.runs.filter((r) => r.previous && !r.yoy)).toHaveLength(1);
    expect(m.rows[0].info['yoy:all'].value).toBe(7);
    expect(m.rows[1].info['yoy:all'].state).toBe('none'); // a missing day is not 0
  });
});
