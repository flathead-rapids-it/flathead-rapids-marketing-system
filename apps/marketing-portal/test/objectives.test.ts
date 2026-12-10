import {
  barPct, itemActions, kpiLine, newObjectiveProblem, objectivesApi, parseTarget, slug, statusActions, targetText, trackedLink, valueText,
} from '../lib/objectives';

describe('numbers in words', () => {
  it('a missing value is a dash, never 0', () => {
    expect(valueText(null)).toBe('—');
    expect(valueText(0)).toBe('0');
    expect(valueText(12345)).toBe('12,345');
  });
  it('target text and bar', () => {
    expect(kpiLine({ status: 'unavailable', target: 930, pct: null, target_by: null, period: 'week' })).toBe('No number yet. Meta has not sent numbers for this yet. They show up a few hours after a post goes live. Target: 930 a week.');
    expect(kpiLine({ status: 'behind', target: 100, pct: 0.4, target_by: null, period: 'week' })).toBe('Behind. 40% of 100');
    expect(targetText({ target: null, pct: null, target_by: null })).toBe('No target');
    expect(targetText({ target: 100, pct: 0.4, target_by: '2027-02-15' })).toBe('40% of 100 by 2027-02-15');
    expect(barPct({ target: null, pct: null })).toBeNull();
    expect(barPct({ target: 100, pct: 1.7 })).toBe(100);
    expect(barPct({ target: 100, pct: 0.25 })).toBe(25);
  });
});

describe('forms', () => {
  it.each([['', null], ['  ', null], ['1,200', 1200], ['0', 0], ['2.5', 2.5], ['-3', undefined], ['abc', undefined], ['1e3', undefined]])('target %j', (t, out) => {
    expect(parseTarget(t)).toBe(out);
  });
  it('new objective problems come in plain words', () => {
    const ok = { name: 'A', goal: 'g', start: '2027-01-01', end: '', ongoing: true };
    expect(newObjectiveProblem(ok)).toBe('');
    expect(newObjectiveProblem({ ...ok, name: ' ' })).toMatch(/name/);
    expect(newObjectiveProblem({ ...ok, goal: '' })).toMatch(/reach/);
    expect(newObjectiveProblem({ ...ok, start: '' })).toMatch(/start/);
    expect(newObjectiveProblem({ ...ok, ongoing: false })).toMatch(/end date/);
    expect(newObjectiveProblem({ ...ok, ongoing: false, end: '2026-12-31' })).toMatch(/before/);
    expect(newObjectiveProblem({ ...ok, ongoing: false, end: '2027-02-01' })).toBe('');
  });
});

describe('what a person may do', () => {
  it('only an admin approves; a manager can withdraw; an ended objective offers nothing', () => {
    expect(itemActions('pending_approval', true, 'active')).toEqual(['approve', 'reject', 'withdraw']);
    expect(itemActions('pending_approval', false, 'active')).toEqual(['withdraw']);
    expect(itemActions('posted', false, 'active')).toEqual(['remove']);
    expect(itemActions('removed', true, 'active')).toEqual([]);
    expect(itemActions('draft', false, 'active')).toEqual(['edit', 'submit', 'delete']);
    expect(itemActions('approved', false, 'active')).toEqual(['schedule', 'post', 'revise']);
    expect(itemActions('approved', true, 'ended')).toEqual([]);
    expect(itemActions('posted', true, 'ended')).toEqual(['remove']);
  });
  it('objective steps follow the API', () => {
    expect(statusActions('draft').map((a) => a.to)).toEqual(['active', 'archived']);
    expect(statusActions('active').map((a) => a.to)).toEqual(['paused', 'ended']);
    expect(statusActions('archived')).toEqual([]);
  });
});

describe('tracked link: a long UTM link, not shortened', () => {
  const o = { name: 'Spring Signups 2027!' };
  const item = '0f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
  it('adds source, medium, campaign and content and keeps the rest of the link', () => {
    const u = new URL(trackedLink('https://club.example/signup?program=spring', o, item, 'instagram')!);
    expect(u.searchParams.get('program')).toBe('spring');
    expect(u.searchParams.get('utm_source')).toBe('instagram');
    expect(u.searchParams.get('utm_medium')).toBe('social');
    expect(u.searchParams.get('utm_campaign')).toBe('spring-signups-2027');
    expect(u.searchParams.get('utm_content')).toBe('1a2b3c4d5e6f'.slice(-8));
  });
  it('no link or an unsafe link gives null', () => {
    expect(trackedLink(null, o, item, 'facebook')).toBeNull();
    expect(trackedLink('javascript:alert(1)', o, item, 'facebook')).toBeNull();
    expect(trackedLink('not a url', o, item, 'facebook')).toBeNull();
  });
  it('slug is short and safe', () => {
    expect(slug('  Ünï — Cödé / 2027  ')).toBe('uni-code-2027');
    expect(slug('!!!')).toBe('objective');
    expect(slug('a'.repeat(100)).length).toBe(40);
  });
});

describe('api paths', () => {
  it('calls the objective routes with the shared request', async () => {
    const seen: [string, string, unknown][] = [];
    const api = objectivesApi({ request: (async (m: string, p: string, b?: unknown) => { seen.push([m, p, b]); return {}; }) as any });
    await api.list('limit=5');
    await api.step('o 1', 'i/2', 'reject', { reason: 'no' });
    await api.setSchedule('o', 'i', { facebook: 'T' }, true);
    await api.postNow('o', 'i', false);
    await api.addSignups('o', { quantity: 3, occurred_on: '2027-01-02' });
    expect(seen).toEqual([
      ['GET', '/campaigns/v1/objectives?limit=5', undefined],
      ['POST', '/campaigns/v1/objectives/o%201/items/i%2F2/reject', { reason: 'no' }],
      ['PUT', '/campaigns/v1/objectives/o/items/i/schedule', { times: { facebook: 'T' }, dry_run: true }],
      ['POST', '/campaigns/v1/objectives/o/items/i/post-now', { dry_run: false }],
      ['POST', '/analytics/v1/objectives/o/signups', { quantity: 3, occurred_on: '2027-01-02' }],
    ]);
  });
});

describe('help for the signups KPI', () => {
  it('has the three parts, so its info icon shows', () => {
    const { helpFor } = require('../lib/glossary');
    const h = helpFor('signups');
    expect(h).not.toBeNull();
    for (const k of ['means', 'matters', 'influence']) expect(h[k].length).toBeGreaterThan(20);
  });
});

describe('signup form', () => {
  const { signupProblem } = require('../lib/signups');
  it('accepts a whole count and a day', () => {
    expect(signupProblem('12', '2026-12-02', '2026-12-09')).toEqual({ error: '', quantity: 12 });
    expect(signupProblem('1,200', '2026-12-02', '2026-12-09')).toEqual({ error: '', quantity: 1200 });
  });
  it.each([['', '2026-12-02'], ['0', '2026-12-02'], ['1.5', '2026-12-02'], ['-2', '2026-12-02'], ['x', '2026-12-02'], ['100001', '2026-12-02'], ['3', ''], ['3', '2027-01-01']])('refuses %j on %j', (q, d) => {
    expect(signupProblem(q, d, '2026-12-09').error).not.toBe('');
  });
});
