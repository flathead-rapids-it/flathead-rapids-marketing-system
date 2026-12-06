import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { helpFor, METRIC_HELP } from '../lib/metricHelp';
import { InfoButton, PAGE, TrendChart } from '../components/measure/parts';
import { resolveRange } from '../lib/measure';

const registry: { metric: string }[] = JSON.parse(readFileSync(join(__dirname, '../../../services/10-analytics/src/registry/metrics.json'), 'utf8'));

describe('metric help', () => {
  it('has an entry for every registry metric', () => {
    const missing = registry.map((m) => m.metric).filter((m) => !METRIC_HELP[m]);
    expect(missing).toEqual([]);
  });
  it('has the three parts for every entry, in plain words', () => {
    for (const [id, h] of Object.entries(METRIC_HELP)) {
      for (const k of ['means', 'matters', 'influence'] as const) expect({ id, k, ok: h[k].trim().length > 20 }).toEqual({ id, k, ok: true });
    }
  });
  it('covers the derived numbers shown on the cards', () => {
    expect(helpFor('engagement_rate')).not.toBeNull();
    expect(helpFor('net_follows')).not.toBeNull();
    expect(helpFor('nonsense')).toBeNull();
  });
  it('renders a keyboard reachable button with a name, and nothing for an unknown metric', () => {
    const html = renderToStaticMarkup(createElement(InfoButton, { metric: 'reach', label: 'Reach' }));
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="About Reach"');
    expect(html).toContain('aria-expanded="false"');
    expect(renderToStaticMarkup(createElement(InfoButton, { metric: 'nonsense', label: 'X' }))).toBe('');
  });
});

describe('width', () => {
  it('the page column can shrink and long words can break', () => {
    expect(PAGE).toContain('grid-cols-[minmax(0,1fr)]');
    expect(PAGE).toContain('[overflow-wrap:anywhere]');
  });
});

describe('resolveRange', () => {
  const today = '2026-12-04';
  it('uses a preset, 28 days when unknown', () => {
    expect(resolveRange({ days: '7' }, today)).toMatchObject({ days: 7, custom: false, range: { from: '2026-11-28', to: today } });
    expect(resolveRange({ days: '5' }, today).days).toBe(28);
  });
  it('uses a valid custom range', () => {
    expect(resolveRange({ from: '2026-11-01', to: '2026-11-10' }, today)).toEqual({ range: { from: '2026-11-01', to: '2026-11-10' }, days: 10, custom: true });
  });
  it('rejects reversed, future, non-date and over-a-year ranges', () => {
    for (const p of [{ from: '2026-11-10', to: '2026-11-01' }, { from: '2026-11-01', to: '2026-12-31' }, { from: 'x', to: 'y' }, { from: '2025-01-01', to: '2026-12-01' }, { from: '2026-02-30', to: '2026-03-01' }]) {
      expect(resolveRange(p, today).custom).toBe(false);
    }
  });
});

describe('trend chart settling shade', () => {
  const pts = Array.from({ length: 10 }, (_, i) => ({ period: `d${i}`, value: i }));
  it('shades only when asked', () => {
    expect(renderToStaticMarkup(createElement(TrendChart, { series: [{ key: 'a', points: pts }], unit: 'count', settle: 3 }))).toContain('Shaded days are still settling');
    expect(renderToStaticMarkup(createElement(TrendChart, { series: [{ key: 'a', points: pts }], unit: 'count' }))).not.toContain('Shaded days are still settling');
  });
});
