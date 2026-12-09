import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GLOSSARY, helpFor } from '../lib/glossary';
import { InfoIcon, MetricLabel } from '../components/InfoIcon';
import { PAGE, TrendChart } from '../components/measure/parts';
import { resolveRange } from '../lib/measure';

const registry: { metric: string }[] = JSON.parse(readFileSync(join(__dirname, '../../../services/10-analytics/src/registry/metrics.json'), 'utf8'));

describe('glossary', () => {
  it('has an entry for every registry metric', () => {
    expect(registry.map((m) => m.metric).filter((m) => !GLOSSARY[m])).toEqual([]);
  });
  it('has the terms staff see by name', () => {
    for (const t of ['reach', 'views', 'impressions', 'likes', 'comments', 'shares', 'saves', 'engagement_rate', 'follows', 'signups', 'plays', 'watch_time', 'link_clicks', 'interactions_std']) expect(helpFor(t)).not.toBeNull();
    expect(helpFor('nonsense')).toBeNull();
  });
  it('every entry has all its fields, in plain words', () => {
    for (const [id, h] of Object.entries(GLOSSARY)) {
      for (const k of ['label', 'means', 'matters', 'influence', 'platforms', 'checkNote'] as const) expect({ id, k, ok: typeof h[k] === 'string' && h[k].trim().length > 3 }).toEqual({ id, k, ok: true });
      for (const k of ['means', 'matters', 'influence'] as const) expect({ id, k, ok: h[k].trim().length > 20 }).toEqual({ id, k, ok: true });
      expect({ id, check: ['verified', 'partly verified', 'not verified'].includes(h.check) }).toEqual({ id, check: true });
      expect(Array.isArray(h.source)).toBe(true);
      h.source.forEach((u) => expect(u).toMatch(/^https:\/\/developers\.facebook\.com\//));
      // A claim marked verified must name the Meta page it came from.
      if (h.check !== 'not verified') expect({ id, cited: h.source.length > 0 }).toEqual({ id, cited: true });
    }
  });
  it('renders a keyboard reachable button with a name, and nothing for an unknown metric', () => {
    const html = renderToStaticMarkup(createElement(InfoIcon, { metric: 'reach', label: 'Reach' }));
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="About Reach"');
    expect(html).toContain('aria-expanded="false"');
    expect(renderToStaticMarkup(createElement(InfoIcon, { metric: 'nonsense', label: 'X' }))).toBe('');
  });
  it('MetricLabel shows the label with its icon', () => {
    const html = renderToStaticMarkup(createElement(MetricLabel, { metric: 'likes', label: 'Likes' }));
    expect(html).toContain('Likes');
    expect(html).toContain('data-info-icon="likes"');
  });
});

// A metric label as the only text of an element means a number is named with no icon beside it.
// Use <MetricLabel metric=".." label=".." /> (or text followed by <InfoIcon />) instead.
describe('every metric label has the icon', () => {
  const LABELS = ['Reach', 'Views', 'Likes', 'Comments', 'Shares', 'Saves', 'Impressions', 'Engagement rate', 'Follows', 'Followers', 'Signups', 'Plays', 'Watch time', 'Link clicks', 'Clicks', 'Interactions', 'Actions'];
  const bare = new RegExp(`>\\s*(${LABELS.join('|')})\\s*</`);
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.tsx') ? [join(d, f)] : []));
  it('no element holds a bare metric label', () => {
    const root = join(__dirname, '../components');
    const hits = walk(root).filter((f) => !f.endsWith('InfoIcon.tsx')).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => (bare.test(l) ? `${f.slice(root.length)}:${i + 1}` : '')).filter(Boolean));
    expect(hits).toEqual([]);
  });
  it('the check itself catches a bare label', () => {
    expect(bare.test('<dt className="x">Views</dt>')).toBe(true);
    expect(bare.test('<dt><MetricLabel metric="views" label="Views" /></dt>')).toBe(false);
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
