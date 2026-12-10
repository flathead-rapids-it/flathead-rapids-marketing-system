import { daysBetween, duplicateProblem, planDuplicate, shiftDate } from '../lib/duplicateObjective';
import type { Item, Kpi, Objective } from '../lib/objectives';

const source = { id: 'o1', name: 'Spring', objective_type: 'awareness', goal_statement: 'Reach', start_date: '2027-03-01', end_date: '2027-03-31', status: 'ended' } as Objective;
const kpi = (metric: string, position: number, over: Partial<Kpi> = {}) =>
  ({ id: metric, objective_id: 'o1', metric, label: metric, source: 'x', target_value: 100, target_by: null, period: 'objective', is_primary: position === 0, position, ...over }) as Kpi;
const post = (id: string, state: Item['state'], over: Partial<Item> = {}) =>
  ({ id, state, kind: 'image', channels: ['facebook'], caption: `cap ${id}`, link_url: null, approved_by: 'sam', rejected_reason: null, assets: [{ item_id: id, asset_variant_id: `v-${id}`, caption: null }], reel: null, ...over }) as Item;

describe('date maths', () => {
  it('counts and shifts whole days', () => {
    expect(daysBetween('2027-03-01', '2027-03-11')).toBe(10);
    expect(shiftDate('2027-03-31', 10)).toBe('2027-04-10');
    expect(shiftDate('2027-03-31', -31)).toBe('2027-02-28');
  });
  it('checks the start date', () => {
    expect(duplicateProblem('2027-04-01')).toBe('');
    expect(duplicateProblem('')).not.toBe('');
    expect(duplicateProblem('2027-13-40')).not.toBe('');
  });
});

describe('planDuplicate', () => {
  const plan = planDuplicate(source, [kpi('b', 1, { target_by: '2027-03-20' }), kpi('a', 0)],
    [post('p1', 'posted'), post('p2', 'approved', { link_url: 'https://x.test' }), post('p3', 'rejected', { kind: 'reel', assets: [], reel: { item_id: 'p3', render_id: 'r1', audio_id: null, audio_title: null, audio_artist: null, audio_duration_ms: null, audio_volume: null, video_volume: null, share_to_feed: true, cover_ms: null, is_ai_generated: false } })], '2027-03-11');

  it('shifts the objective and KPI dates by the same days', () => {
    expect(plan.objective.start_date).toBe('2027-03-11');
    expect(plan.objective.end_date).toBe('2027-04-10');
    expect(plan.objective.kpis.map((k) => (k as { metric: string }).metric)).toEqual(['a', 'b']);
    expect(plan.objective.kpis[1]).toMatchObject({ target_by: '2027-03-30', target_value: 100 });
    expect(plan.objective.name).toBe('Spring (copy)');
  });
  it('keeps no end date open', () => {
    expect(planDuplicate({ ...source, end_date: null }, [], [], '2027-05-01').objective.end_date).toBeNull();
  });
  it('copies every post with its text, and nothing about approval or schedule', () => {
    expect(plan.items).toHaveLength(3);
    expect(plan.items[1].body).toEqual({ kind: 'image', channels: ['facebook'], caption: 'cap p2', link_url: 'https://x.test' });
    for (const i of plan.items) expect(Object.keys(i.body).sort()).not.toEqual(expect.arrayContaining(['state']));
    expect(JSON.stringify(plan)).not.toMatch(/approved_by|rejected_reason|scheduled|dry_run|"state"/);
  });
  it('links photos and Reels by id', () => {
    expect(plan.items[0].photos).toEqual(['v-p1']);
    expect(plan.items[2].reelRenderId).toBe('r1');
    expect(plan.items[0].reelRenderId).toBeNull();
  });
});
