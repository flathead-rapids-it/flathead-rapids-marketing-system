import type { TodayRow, TodayView } from '../lib/objectives';
import { LIVE_MEANING, PRACTICE_MEANING, RESCHEDULE_LEAD_MS, bandOf, controlsFor, heldCheck, heldWas, pauseToastText, rescheduleTimes, countdownText, groupPosts, justPosted, needsYou, nextUp, objectiveIdOf, objectivesInView, staleText, timeText } from '../lib/today';

const NOW = Date.parse('2027-03-10T18:00:00Z'); // 11:00 in Denver
const OBJ = '11111111-1111-4111-8111-111111111111';
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const row = (over: Partial<TodayRow>): TodayRow => ({
  item_id: 'i1', channel: 'facebook', objective_id: OBJ, objective_name: 'Spring signups', objective_status: 'active', kind: 'image',
  caption_start: 'Sign up now', item_state: 'approved', photo_variant_id: 'v1', scheduled_at: at(30), state: 'scheduled', dry_run: true,
  fired_at: null, result: null, updated_at: at(-60), ...over,
});
const view = (over: Partial<TodayView> = {}): TodayView => ({ needs_you: [], next_up: [], just_posted: [], pending_count: 0, truncated: false, version: 'v', ...over });

describe('groupPosts', () => {
  it('joins Facebook and Instagram rows of one post, and keeps two posts apart', () => {
    const posts = groupPosts([row({}), row({ channel: 'instagram' }), row({ item_id: 'i2' })]);
    expect(posts).toHaveLength(2);
    expect(posts[0].channels).toEqual(['facebook', 'instagram']);
  });
  it('says mixed when one channel is live and the other practice', () => {
    expect(groupPosts([row({ dry_run: true }), row({ channel: 'instagram', dry_run: false })])[0].mode).toBe('mixed');
  });
});

describe('nextUp', () => {
  it('lists the 3 soonest posts', () => {
    const rows = [60, 10, 30, 5, 90].map((m, i) => row({ item_id: `i${i}`, scheduled_at: at(m) }));
    expect(nextUp(view({ next_up: rows })).map((p) => p.item_id)).toEqual(['i3', 'i1', 'i2']);
  });
});

describe('justPosted', () => {
  it('takes the first 5 (the API lists newest first) and marks practice runs', () => {
    const rows = Array.from({ length: 7 }, (_, i) => row({ item_id: `i${i}`, state: 'done', scheduled_at: at(-i) }));
    const list = justPosted(view({ just_posted: rows }));
    expect(list).toHaveLength(5);
    expect(list[0].item_id).toBe('i0');
    expect(list[0].dry_run).toBe(true);
  });
});

describe('needsYou', () => {
  it('names failed, unknown and held posts, unknown first, with the reason in plain words', () => {
    const lines = needsYou(view({
      needs_you: [
        row({ item_id: 'h', state: 'cancelled', held: true, result: { code: 'PAUSED', held: true, message: 'Held while paused. Nothing was posted.' } }),
        row({ item_id: 'f', state: 'failed', result: { code: 'PUBLISH_FAILED', message: 'Publisher answered 400' } }),
        row({ item_id: 'u', state: 'unknown', result: { code: 'PUBLISH_UNKNOWN' } }),
      ],
    }));
    expect(lines.map((l) => [l.post.item_id, l.kind])).toEqual([['u', 'unknown'], ['f', 'failed'], ['h', 'held']]);
    expect(lines[0].detail).toMatch(/Facebook Page/);
    expect(lines[1].detail).toBe('Publisher answered 400');
    expect(lines[2].detail).toBe('Held while paused. Nothing was posted.');
    expect(JSON.stringify(lines)).not.toMatch(/dry run|schedule row/i);
  });
  it('still reads a failed post with no saved reason', () => {
    expect(needsYou(view({ needs_you: [row({ state: 'failed', result: null })] }))[0].detail).toBe('The post failed. No reason was saved.');
  });
});

describe('bandOf', () => {
  it('is practice when every waiting post is a practice run, and explains what that means', () => {
    const b = bandOf(view({ next_up: [row({})] }));
    expect(b?.mode).toBe('practice');
    expect(b?.text).toBe(PRACTICE_MEANING);
    expect(PRACTICE_MEANING).toMatch(/never sent to Facebook or Instagram/);
    expect(PRACTICE_MEANING).toMatch(/type LIVE/);
  });
  it('shows no band when nothing is waiting, even if LIVE posts exist elsewhere on the page', () => {
    expect(bandOf(view())).toBeNull();
    expect(bandOf(view({ just_posted: [row({ dry_run: false, state: 'done' })], needs_you: [row({ dry_run: false, state: 'failed' })] }))).toBeNull();
  });
  it('is live when a post is live, and mixed with counts', () => {
    expect(bandOf(view({ next_up: [row({ dry_run: false })] }))).toMatchObject({ mode: 'live', text: LIVE_MEANING });
    const b = bandOf(view({ next_up: [row({ dry_run: false }), row({ item_id: 'i2', dry_run: false }), row({ item_id: 'i3' })] }));
    expect(b).toMatchObject({ mode: 'mixed', live: 2, practice: 1, text: '2 LIVE, 1 PRACTICE' });
  });
  it('is paused when every waiting post belongs to a paused objective', () => {
    expect(bandOf(view({ next_up: [row({ objective_status: 'paused', dry_run: false })] }))?.mode).toBe('paused');
  });
});

describe('time words', () => {
  it('counts down from the local clock', () => {
    expect(countdownText(at(42), NOW)).toBe('in 42 min');
    expect(countdownText(at(125), NOW)).toBe('in 2 h 5 min');
    expect(countdownText(at(180), NOW)).toBe('in 3 h');
    expect(countdownText(at(0.2), NOW)).toBe('in less than a minute');
    expect(countdownText(at(-3), NOW)).toBe('3 min late');
  });
  it('writes Denver time with Today and Tomorrow', () => {
    expect(timeText(at(60), NOW)).toBe('Today 12:00 PM');
    expect(timeText(at(24 * 60), NOW)).toBe('Tomorrow 11:00 AM');
  });
  it('says the screen is not live and when it last updated', () => {
    expect(staleText(NOW)).toBe('Last updated 11:00 AM. Not live. Do not rely on this screen.');
    expect(staleText(null)).toMatch(/Not live/);
  });
});

describe('objective filter', () => {
  it('accepts only an id', () => {
    expect(objectiveIdOf(OBJ.toUpperCase())).toBe(OBJ);
    expect(objectiveIdOf('abc')).toBeNull();
    expect(objectiveIdOf(null)).toBeNull();
  });
  it('lists up to 3 distinct objectives in view', () => {
    const rows = ['a', 'b', 'a', 'c', 'd'].map((o, i) => row({ item_id: `i${i}`, objective_id: o, objective_name: o.toUpperCase() }));
    expect(objectivesInView(view({ next_up: rows })).map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('W-4b actions', () => {
  const held = (over: Partial<TodayRow> = {}) => row({ state: 'cancelled', held: true, objective_status: 'active', scheduled_at: at(-60), result: { code: 'PAUSED', held: true }, ...over });

  it('reschedules +1 day, and adds days until the time is 6+ minutes ahead', () => {
    const p = groupPosts([held()])[0];
    expect(rescheduleTimes(p, NOW).facebook).toBe(new Date(NOW - 60 * 60_000 + 86_400_000).toISOString());
    const old = groupPosts([held({ scheduled_at: at(-3 * 1440) })])[0];
    const t = Date.parse(rescheduleTimes(old, NOW).facebook);
    expect(t).toBeGreaterThanOrEqual(NOW + RESCHEDULE_LEAD_MS);
    expect((t - Date.parse(old.scheduled_at)) % 86_400_000).toBe(0);
  });

  it('offers held buttons only for an active objective with nothing else scheduled', () => {
    const v = view({ needs_you: [held()] });
    expect(heldCheck(groupPosts(v.needs_you)[0], v).ok).toBe(true);
    const paused = view({ needs_you: [held({ objective_status: 'paused' })] });
    expect(heldCheck(groupPosts(paused.needs_you)[0], paused).ok).toBe(false);
    const other = view({ needs_you: [held()], next_up: [row({ channel: 'instagram' })] });
    expect(heldCheck(groupPosts(other.needs_you)[0], other).ok).toBe(false);
    const ended = view({ needs_you: [held({ objective_status: 'ended' })] });
    expect(heldCheck(groupPosts(ended.needs_you)[0], ended).ok).toBe(false);
  });

  it('lists pause controls with LIVE counts, and says what Pause and Resume do', () => {
    const v = view({ next_up: [row({ dry_run: false })] });
    const [c] = controlsFor([{ id: OBJ, name: 'Spring', status: 'active' }, { id: 'x', name: 'Done', status: 'ended' }], v, null);
    expect(c).toMatchObject({ live: 1, waiting: 1, status: 'active' });
    expect(controlsFor([{ id: OBJ, name: 'Spring', status: 'active' }], v, 'other')).toHaveLength(0);
    expect(pauseToastText('Spring', 'paused', 1)).toMatch(/held, not dropped/);
    expect(pauseToastText('Spring', 'active', 2)).toMatch(/2 LIVE posts/);
  });
});

describe('H1: held post shows its original mode', () => {
  const held = (dry_run: boolean) => row({ state: 'cancelled', held: true, dry_run, result: { code: 'PAUSED', held: true } });
  it('names LIVE, PRACTICE and a mix', () => {
    expect(heldWas(groupPosts([held(false)])[0])).toBe('LIVE');
    expect(heldWas(groupPosts([held(true)])[0])).toBe('PRACTICE');
    expect(heldWas(groupPosts([held(false), row({ channel: 'instagram', state: 'cancelled', held: true, dry_run: true })])[0])).toBe('LIVE and PRACTICE');
  });
  it('puts the mode in the held title', () => {
    expect(needsYou(view({ needs_you: [held(false)] }))[0].title).toMatch(/Held \(LIVE\)/);
    expect(needsYou(view({ needs_you: [held(true)] }))[0].title).toMatch(/Held \(PRACTICE\)/);
  });
});

import { cardsOf, kpiErrorText } from '../lib/today';

describe('Results so far: a failed KPI', () => {
  it('gives one plain line with the real reason', () => {
    expect(kpiErrorText('Analytics answered 502')).toBe('Could not load this number. Analytics answered 502.');
    expect(kpiErrorText('Analytics is not configured.')).toBe('Could not load this number. Analytics is not configured.');
    expect(kpiErrorText(null)).toBe('Could not load this number.');
  });
  it('treats an answer without a data list as no cards, not a crash', () => {
    expect(cardsOf({} as { data?: number[] })).toEqual([]);
    expect(cardsOf(undefined)).toEqual([]);
    expect(cardsOf({ data: [1] })).toEqual([1]);
  });
});
