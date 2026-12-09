import { KPI_REASON, MIN_HISTORY, nice, suggestTarget, weeksBetween, type Baselines, type Plan } from '../lib/kpiHelp';
import { TEMPLATES } from '../../../services/07-campaign-planner/src/objectives/templates';

const sp = (p25: number, median: number, p75: number, n: number) => ({ p25, median, p75, n });
const base: Baselines = {
  as_of: '2026-12-09', n_posts: 20,
  per_post: [
    { platform: 'facebook', kind: 'photo', n_posts: 14, first: '2026-06-02', last: '2026-12-01', metrics: { reach: sp(100, 280, 490, 14), views: sp(490, 706, 976, 14), comments: sp(0, 0, 0, 14), saves: null } },
    { platform: 'instagram', kind: 'reel', n_posts: 3, first: '2026-07-01', last: '2026-07-22', metrics: { reach: sp(240, 334, 473, 3) } },
  ],
  per_week: [{ platform: 'facebook', n_weeks: 12, first: '2026-06-01', last: '2026-11-30', metrics: { views: sp(770, 1408, 2302, 12), likes: sp(13, 22, 44, 3) } }],
};
const plan = (items: Plan['items'], end: string | null = '2026-03-01'): Plan => ({ start_date: '2026-01-01', end_date: end, items });
const photoOnFb = { kind: 'image' as const, channels: ['facebook' as const] };

describe('suggestTarget: from past posts', () => {
  it('multiplies the per-post numbers by the planned posts and says what it is based on', () => {
    const s = suggestTarget('views', 'objective', plan([photoOnFb, photoOnFb, photoOnFb]), base);
    expect(s).toMatchObject({ type: 'range', low: 1500, typical: 2100, stretch: 2900, guess: false });
    expect((s as { basis: string }).basis).toBe('Based on 14 past posts, Jun 2026 to Dec 2026 (Facebook photo posts), times 3 planned posts.');
  });
  it('adds a double-count note to reach', () => {
    const s = suggestTarget('reach', 'objective', plan([photoOnFb]), base);
    expect((s as { basis: string }).basis).toContain('counts twice');
  });
  it('low is not above typical, and typical is not above stretch', () => {
    const s = suggestTarget('views', 'objective', plan([photoOnFb]), base) as { low: number; typical: number; stretch: number };
    expect(s.low).toBeLessThanOrEqual(s.typical);
    expect(s.typical).toBeLessThanOrEqual(s.stretch);
  });
  it('a metric that is mostly 0 gets no suggestion instead of a target of 0', () => {
    expect(suggestTarget('comments', 'objective', plan([photoOnFb]), base)).toMatchObject({ type: 'none' });
  });
});

describe('suggestTarget: not enough history', () => {
  it(`under ${MIN_HISTORY} past posts it says so and gives a starter range marked as a guess`, () => {
    const s = suggestTarget('reach', 'objective', plan([{ kind: 'reel', channels: ['instagram'] }]), base);
    expect(s).toMatchObject({ type: 'range', guess: true, low: 100, typical: 250, stretch: 500 });
    expect((s as { basis: string }).basis).toMatch(/^Not enough history/);
  });
  it('a group with no numbers at all is also a guess, scaled by posts and channels', () => {
    const s = suggestTarget('saves', 'objective', plan([{ kind: 'image', channels: ['facebook', 'instagram'] }]), base);
    expect(s).toMatchObject({ guess: true, typical: 2 });
  });
  it('no baselines (could not load) is a guess too', () => {
    expect(suggestTarget('views', 'objective', plan([photoOnFb]), null)).toMatchObject({ guess: true });
  });
  it('link clicks have no history, so always a guess', () => {
    expect(suggestTarget('link_clicks', 'objective', plan([photoOnFb]), base)).toMatchObject({ guess: true });
  });
});

describe('suggestTarget: signups and weeks', () => {
  it('signups never get a number', () => {
    const s = suggestTarget('signups', 'objective', plan([photoOnFb]), base);
    expect(s.type).toBe('none');
    expect((s as { reason: string }).reason).toMatch(/no past number/);
  });
  it('without planned posts it scales the weekly numbers by the weeks between the dates', () => {
    expect(weeksBetween('2026-01-01', '2026-02-11')).toBe(6);
    const s = suggestTarget('views', 'objective', plan([], '2026-02-11'), base);
    expect(s).toMatchObject({ type: 'range', typical: 8400 });
    expect((s as { basis: string }).basis).toContain('12 past weeks');
  });
  it('a per-week KPI uses one week, a per-month KPI 4.35 weeks', () => {
    expect(suggestTarget('views', 'week', plan([]), base)).toMatchObject({ typical: 1400 });
    expect(suggestTarget('views', 'month', plan([]), base)).toMatchObject({ typical: 6100 });
  });
  it('an objective with no end date and no posts asks for one instead of guessing', () => {
    expect(suggestTarget('views', 'objective', plan([], null), base)).toMatchObject({ type: 'none' });
  });
  it('weekly history under the minimum is a guess', () => {
    expect(suggestTarget('likes', 'week', plan([]), base)).toMatchObject({ guess: true });
  });
});

describe('helpers and reasons', () => {
  it('rounds to two significant figures', () => {
    expect([nice(3), nice(87), nice(2143), nice(48210)]).toEqual([3, 87, 2100, 48000]);
  });
  it('every default KPI of every template has a one-line reason', () => {
    for (const t of TEMPLATES) for (const k of t.kpis) expect({ t: t.key, k: k.metric, ok: (KPI_REASON[t.key]?.[k.metric] ?? '').length > 10 }).toEqual({ t: t.key, k: k.metric, ok: true });
  });
});
