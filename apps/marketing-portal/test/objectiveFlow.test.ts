import { readParam } from '../lib/deeplink';
import { LIST_FILTERS, checklistOf, defaultTab, hasMore, listCountText, listFilterOf, listStage, matchesQuery, mergePage, missingOf, needsWorkLine, nextStep, stageOf, stepParams } from '../lib/objectiveFlow';
import type { Item, Objective } from '../lib/objectives';

const TODAY = '2027-03-10';
const obj = (status: string, start = '2027-03-01', end: string | null = '2027-03-31') => ({ status, start_date: start, end_date: end }) as { status: Objective['status']; start_date: string; end_date: string | null };
const item = (id: string, state: Item['state'], over: Partial<Item> = {}) =>
  ({ id, state, kind: 'image', caption: 'Hi', channels: ['facebook'], assets: [{ item_id: id, asset_variant_id: 'v', caption: null }], reel: null, ...over }) as Item;

describe('stageOf', () => {
  it('returns each of the seven stages', () => {
    expect(stageOf(obj('draft'), [], TODAY)).toBe('draft');
    expect(stageOf(obj('draft'), [item('a', 'draft')], TODAY)).toBe('planning');
    expect(stageOf(obj('draft'), [item('a', 'rejected'), item('b', 'approved')], TODAY)).toBe('planning');
    expect(stageOf(obj('active'), [item('a', 'pending_approval'), item('b', 'approved')], TODAY)).toBe('ready');
    expect(stageOf(obj('active', '2027-03-20'), [item('a', 'approved')], TODAY)).toBe('scheduled');
    expect(stageOf(obj('active'), [item('a', 'approved')], TODAY)).toBe('scheduled');
    expect(stageOf(obj('active'), [item('a', 'approved'), item('b', 'posted')], TODAY)).toBe('live');
    expect(stageOf(obj('paused'), [item('a', 'draft')], TODAY)).toBe('paused');
    expect(stageOf(obj('ended'), [item('a', 'posted')], TODAY)).toBe('done');
    expect(stageOf(obj('archived'), [], TODAY)).toBe('done');
  });
  it('is live when a schedule row falls on today in Denver time', () => {
    const row = { item_id: 'a', state: 'scheduled', scheduled_at: '2027-03-10T20:00:00Z', dry_run: true };
    expect(stageOf(obj('active'), [item('a', 'approved')], TODAY, [row])).toBe('live');
    expect(stageOf(obj('active'), [item('a', 'approved')], TODAY, [{ ...row, scheduled_at: '2027-03-12T20:00:00Z' }])).toBe('scheduled');
  });
});

describe('listStage', () => {
  it('reads the stage from counts', () => {
    expect(listStage({ ...obj('draft'), item_count: 0 }, TODAY)).toBe('draft');
    expect(listStage({ ...obj('draft'), item_count: 2 }, TODAY)).toBe('planning');
    expect(listStage({ ...obj('active'), item_count: 2 }, TODAY)).toBe('live');
    expect(listStage({ ...obj('active', '2027-04-01', null), item_count: 2 }, TODAY)).toBe('scheduled');
    expect(listStage({ ...obj('paused'), item_count: 2 }, TODAY)).toBe('paused');
  });
});

describe('nextStep', () => {
  it('draft: add the first post', () => {
    expect(nextStep('draft', [])).toEqual({ text: 'Add your first post.', button: { label: 'Add post', tab: 'posts', add: 'image' } });
  });
  it('planning: names what is missing, then asks to send', () => {
    const lacking = [item('a', 'draft', { assets: [] }), item('b', 'draft', { assets: [] }), item('c', 'draft', { assets: [] }), item('d', 'draft')];
    expect(nextStep('planning', lacking).text).toBe('3 posts need photos.');
    expect(nextStep('planning', lacking).button).toMatchObject({ label: 'Open first one', item: 'a' });
    expect(nextStep('planning', [item('a', 'draft', { assets: [] })]).text).toBe('1 post needs a photo.');
    expect(nextStep('planning', [item('a', 'draft', { caption: ' ' })]).text).toBe('1 post needs a caption.');
    expect(nextStep('planning', [item('a', 'draft', { channels: [] })]).text).toBe('1 post needs a channel.');
    expect(nextStep('planning', [item('a', 'rejected')]).text).toBe('1 post was sent back. See why and fix.');
    expect(nextStep('planning', [item('a', 'draft')]).text).toBe('Send them for approval.');
  });
  it('ready: admin and not admin', () => {
    const items = [item('a', 'pending_approval'), item('b', 'pending_approval')];
    expect(nextStep('ready', items, { isAdmin: true })).toMatchObject({ text: '2 posts are waiting for you.', button: { label: 'Open approvals', item: 'a' } });
    expect(nextStep('ready', items, { isAdmin: false })).toMatchObject({ text: 'Waiting for approval.', button: { copy: true } });
    expect(nextStep('ready', [item('a', 'pending_approval')], { isAdmin: true }).text).toBe('1 post is waiting for you.');
  });
  it('scheduled: pick times, then count days', () => {
    const items = [item('a', 'approved')];
    expect(nextStep('scheduled', items)).toMatchObject({ text: 'Pick when each post goes out.', button: { label: 'Schedule', item: 'a' } });
    const now = new Date('2027-03-10T12:00:00Z');
    const row = { item_id: 'a', state: 'scheduled', scheduled_at: '2027-03-12T12:00:00Z', dry_run: true };
    expect(nextStep('scheduled', items, { schedules: [row], now }).text).toBe('First post in 2 days, practice run.');
    expect(nextStep('scheduled', items, { schedules: [{ ...row, dry_run: false }], now }).text).toBe('First post in 2 days.');
  });
  it('live, paused, done', () => {
    const now = new Date('2027-03-10T15:00:00Z');
    const rows = ['a', 'b'].map((id) => ({ item_id: id, state: 'scheduled', scheduled_at: '2027-03-10T22:00:00Z', dry_run: false }));
    expect(nextStep('live', [item('a', 'approved'), item('b', 'approved')], { schedules: rows, now }).text).toBe('Today: 2 posts to go.');
    expect(nextStep('paused', []).button).toMatchObject({ label: 'Resume' });
    expect(nextStep('done', []).button).toMatchObject({ tab: 'results' });
  });
});

// The server's incompleteReasons (services/07-campaign-planner/src/objectives/item-store.ts), copied for the comparison.
function serverReasons(p: Pick<Item, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): string[] {
  const missing: string[] = [];
  if (p.kind === 'reel' ? !p.reel : p.assets.length < 1) missing.push(p.kind === 'reel' ? 'a reel' : 'a photo');
  if (!p.caption.trim()) missing.push('a caption');
  if (!p.channels.length) missing.push('a channel');
  return missing;
}

describe('checklistOf', () => {
  it('gives the same reasons as the server on 10 crafted posts', () => {
    const reel = { item_id: 'r', render_id: 'x', audio_title: null, audio_artist: null };
    const asset = [{ item_id: 'a', asset_variant_id: 'v', caption: null }];
    const posts = [
      { kind: 'image', caption: 'x', channels: ['facebook'], assets: asset, reel: null },
      { kind: 'image', caption: '', channels: ['facebook'], assets: asset, reel: null },
      { kind: 'image', caption: '  ', channels: [], assets: [], reel: null },
      { kind: 'image', caption: 'x', channels: [], assets: asset, reel: null },
      { kind: 'image', caption: 'x', channels: ['instagram'], assets: [], reel: null },
      { kind: 'reel', caption: 'x', channels: ['instagram'], assets: [], reel },
      { kind: 'reel', caption: 'x', channels: ['instagram'], assets: asset, reel: null },
      { kind: 'reel', caption: '', channels: [], assets: [], reel: null },
      { kind: 'reel', caption: 'x', channels: [], assets: [], reel },
      { kind: 'image', caption: 'x', channels: ['facebook', 'instagram'], assets: asset, reel },
    ] as never[];
    for (const p of posts) expect(missingOf(p)).toEqual(serverReasons(p));
    expect(checklistOf(posts[5]).map((c) => c.label)).toEqual(['Reel', 'Caption', 'Channel']);
  });
});

describe('list helpers', () => {
  it('needsWorkLine skips counts the server does not send', () => {
    expect(needsWorkLine({})).toBeNull();
    expect(needsWorkLine({ pending_count: 2 })).toBe('2 waiting for approval');
    expect(needsWorkLine({ incomplete_count: 3, rejected_count: 1, pending_count: 2 })).toBe('3 posts need work, 1 sent back, 2 waiting for approval');
  });
  it('defaultTab opens Goals only for a draft', () => {
    expect(defaultTab(null)).toBe('goals');
    expect(defaultTab('draft')).toBe('goals');
    expect(defaultTab('planning')).toBe('posts');
  });
});

describe('first post button', () => {
  it('opens the photo form, which ?add=image does and ?add=1 did not', () => {
    const b = nextStep('draft', []).button!;
    expect(stepParams(b)).toEqual({ tab: 'posts', item: null, add: 'image' });
  });
  it('other buttons clear add', () => {
    expect(stepParams(nextStep('done', []).button!)).toEqual({ tab: 'results', item: null, add: null });
  });
});

describe('objective list: filter, search, paging', () => {
  const o = { id: 'abc-123', name: 'Spring Signups', goal_statement: 'Fill the U12 teams', primary_kpi: 'Signups' };
  it('has a Paused filter and ignores unknown statuses', () => {
    expect(LIST_FILTERS.map((f) => f.value)).toContain('paused');
    expect(listFilterOf('paused')).toBe('paused');
    expect(listFilterOf('nope')).toBe('');
    expect(listFilterOf(null)).toBe('');
  });
  it('search matches name, goal, KPI and ID, ignoring case and spaces', () => {
    expect(matchesQuery(o, '')).toBe(true);
    expect(matchesQuery(o, '  spring ')).toBe(true);
    expect(matchesQuery(o, 'u12')).toBe(true);
    expect(matchesQuery(o, 'SIGNUPS')).toBe(true);
    expect(matchesQuery(o, 'C-12')).toBe(true);
    expect(matchesQuery(o, 'fall')).toBe(false);
    expect(matchesQuery({ ...o, primary_kpi: null }, 'x')).toBe(false);
  });
  it('Show more appends a page and never doubles a row', () => {
    const a = [{ id: '1', n: 'old' }, { id: '2', n: 'b' }];
    expect(mergePage(a, [{ id: '2', n: 'new' }, { id: '3', n: 'c' }]).map((x) => x.id)).toEqual(['1', '2', '3']);
    expect(hasMore(50, 61)).toBe(true);
    expect(hasMore(61, 61)).toBe(false);
    expect(hasMore(0, 0)).toBe(false);
  });
  it('count line tells how much is loaded', () => {
    expect(listCountText(0, 0, 0, '')).toBe('No objectives yet.');
    expect(listCountText(1, 1, 1, '')).toBe('1 objective');
    expect(listCountText(50, 50, 60, '')).toBe('50 of 60 objectives');
    expect(listCountText(2, 50, 60, 'x')).toBe('2 of 50 loaded match (60 in all)');
  });
});

describe('list params are separate from the Reel picker params', () => {
  it('?rq, ?rf and ?pick do not touch the objective list search or filter', () => {
    const search = '?id=x&rq=beach&rf=posted&pick=reel';
    expect(readParam(search, 'q')).toBeNull();
    expect(readParam(search, 'status')).toBeNull();
    expect(listFilterOf(readParam(search, 'rf'))).toBe('');
  });
});
