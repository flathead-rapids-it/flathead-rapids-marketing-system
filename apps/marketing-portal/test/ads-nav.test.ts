import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { adsTodayLines, plansForObjective } from '../lib/ads-nav';
import { fixtureFlags, fixturePlans } from '../app/ads/_lib/fixtures';
import { planProblems } from '../app/ads/_lib/plans';
import { navFor, splitNav } from '../lib/nav';
import { AdsLineView } from '../components/today/AdsLine';
import { AdsPlansView } from '../components/objective/AdsPlans';

const ready = (p: Parameters<typeof planProblems>[0]) => planProblems(p).length === 0;

describe('nav entries', () => {
  it('puts Ads and Creatives under More, never in the 4 phone tabs', () => {
    const { tabs, more } = splitNav(navFor(['marketing_manager']));
    expect(tabs.map((t) => t.label)).not.toEqual(expect.arrayContaining(['Ads']));
    expect(more.map((m) => m.href)).toEqual(expect.arrayContaining(['/ads/', '/creatives/']));
    expect(tabs.length).toBeLessThanOrEqual(4);
  });
});

describe('adsTodayLines', () => {
  const plans = fixturePlans();
  it('says nothing when there is nothing to say, or when the load failed', () => {
    expect(adsTodayLines([], fixtureFlags(), ready)).toEqual([]);
    expect(adsTodayLines(null, null, ready)).toEqual([]);
  });
  it('counts a finished draft as waiting for approval (fixtures have one)', () => {
    const l = adsTodayLines(plans, fixtureFlags(), ready);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: 'approval', text: '1 ad plan is waiting for approval.', href: '/ads/?status=draft' });
  });
  it('does not count a draft with problems, nor an approved plan', () => {
    const half = plans.map((p) => (p.status === 'draft' ? { ...p, name: '' } : p));
    expect(adsTodayLines(half, fixtureFlags(), ready)).toEqual([]);
  });
  it('says so when the kill switch has ads switched off, first', () => {
    const l = adsTodayLines(plans, { ...fixtureFlags(), ads_enabled: false }, ready);
    expect(l.map((x) => x.kind)).toEqual(['switched_off', 'approval']);
  });
  it('renders nothing for no lines and a 44 px link for a line', () => {
    expect(renderToStaticMarkup(createElement(AdsLineView, { lines: [] }))).toBe('');
    const html = renderToStaticMarkup(createElement(AdsLineView, { lines: adsTodayLines(plans, fixtureFlags(), ready) }));
    expect(html).toContain('min-h-11');
    expect(html).toContain('href="/ads/?status=draft"');
    expect(html).not.toContain('max-w-');
  });
});

describe('Objectives: ad plans section', () => {
  const plans = fixturePlans();
  it('keeps only plans of that objective', () => {
    const got = plansForObjective(plans, 'obj-spring');
    expect(got.length).toBe(plans.length);
    expect(plansForObjective(plans, 'other')).toEqual([]);
  });
  it('links each plan and the filtered Ads list', () => {
    const html = renderToStaticMarkup(createElement(AdsPlansView, { objectiveId: 'obj-spring', plans: plansForObjective(plans, 'obj-spring') }));
    expect(html).toContain('href="/ads/?objective=obj-spring"');
    expect(html).toContain('href="/ads/plan/?id=11111111-1111-4111-8111-111111111111"');
    expect(html).not.toContain('max-w-');
  });
  it('says plainly when none are linked', () => {
    expect(renderToStaticMarkup(createElement(AdsPlansView, { objectiveId: 'x', plans: [] }))).toContain('No ad plans are linked');
  });
});
