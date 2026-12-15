import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ScoreBars, { ScoreBadge } from '../components/ScoreBars';
import { actionFor, flagsOf, percent, selectState, toggleAll } from '../lib/review';

const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const score = (e: number | null, v: number | null, h: number | null) => ({ score_explicit: e, score_violence: v, score_hate: h });

describe('select all', () => {
  it('selects every loaded item, then clears', () => {
    const all = toggleAll(items, new Set(['a']));
    expect([...all]).toEqual(['a', 'b', 'c']);
    expect(toggleAll(items, all).size).toBe(0);
  });
  it('reports none, some and all', () => {
    expect(selectState(items, new Set())).toBe('none');
    expect(selectState(items, new Set(['b']))).toBe('some');
    expect(selectState(items, new Set(['a', 'b', 'c']))).toBe('all');
  });
  it('has a Shift+X key and keeps x as single toggle', () => {
    expect(actionFor({ key: 'X' }, false)).toBe('toggleAll');
    expect(actionFor({ key: 'x' }, false)).toBe('toggle');
  });
});

describe('zero scores are hidden', () => {
  it('keeps only scores above exactly 0, including tiny ones', () => {
    expect(flagsOf(score(0, 0.3, 0)).map((s) => s.label)).toEqual(['Violence']);
    expect(flagsOf(score(0, 0, 0))).toEqual([]);
  });
  it('writes a tiny score as <1%, never 0%', () => {
    expect(percent(0.3)).toBe('<1%');
    expect(percent(12.4)).toBe('12%');
  });
  it('shows No flags instead of zeros', () => {
    const html = renderToStaticMarkup(createElement(ScoreBars, { item: score(0, 0, 0) }));
    expect(html).toContain('No flags');
    expect(html).not.toContain('0%');
    expect(renderToStaticMarkup(createElement(ScoreBadge, { item: score(0, 0, 0) }))).toContain('No flags');
  });
  it('lists only the non-zero labels', () => {
    const html = renderToStaticMarkup(createElement(ScoreBars, { item: score(0, 61, 0) }));
    expect(html).toContain('Violence');
    expect(html).not.toContain('Nudity');
  });
});
