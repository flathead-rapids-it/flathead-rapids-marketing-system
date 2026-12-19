import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachProblem, focusCaptionSoon, objectiveMatches, objectiveReelPath, readyInMinutes, waitingText } from '../lib/reel-draft';

const O = '22222222-2222-4222-8222-222222222222';
const I = '11111111-1111-4111-8111-111111111111';
const src = (f: string) => readFileSync(join(__dirname, '..', 'components', f), 'utf8');
const err = (status: number, code?: string, message = '') => Object.assign(new Error(message), { status, code });

describe('a Reel that is still being made', () => {
  const t0 = Date.parse('2026-12-19T10:00:00Z');
  it('says about how many minutes, never less than 1', () => {
    expect(readyInMinutes('2026-12-19T10:00:00Z', t0)).toBe(1);
    expect(readyInMinutes('2026-12-19T10:00:00Z', t0 + 30_000)).toBe(1);
    expect(readyInMinutes('2026-12-19T10:00:00Z', t0 + 600_000)).toBe(1);
    expect(readyInMinutes(null, t0)).toBe(1);
    expect(readyInMinutes('not a date', t0)).toBe(1);
  });
  it('tells the person to keep the tab open', () => {
    expect(waitingText(2)).toMatch(/^Ready in about 2 min\./);
    expect(waitingText(1)).toContain('Keep this tab open');
  });
  it('waits and adds the Reel by itself, with the button disabled and a reason', () => {
    const t = src('ReelDetail.tsx');
    expect(t).toContain('waitingText(readyInMinutes(render.created_at))');
    expect(t).toContain("label: ret && !gone ? 'Use this Reel' : 'Post this Reel'");
    expect(t).toContain('openPostRef.current(id)');
    expect(t).toContain('RENDER_POLL_MS');
  });
});

describe('what the person reads when the planner says no', () => {
  it('a Reel not ready yet is a wait, a 400 is a wait too, and neither shows a status', () => {
    expect(attachProblem(err(409, 'REEL_NOT_READY', 'Reel is not complete yet')).kind).toBe('wait');
    const p = attachProblem(err(400, undefined, 'Reel is not complete yet'));
    expect(p.kind).toBe('wait');
    expect(p.text).not.toMatch(/400|complete yet/);
  });
  it('a failed or missing Reel stops with plain words', () => {
    expect(attachProblem(err(409, 'REEL_FAILED')).kind).toBe('stop');
    expect(attachProblem(err(404, 'REEL_MISSING')).text).toContain('gone');
  });
  it('a hidden Reel or a repeat in the objective asks first', () => {
    expect(attachProblem(err(409, 'REEL_HIDDEN')).kind).toBe('confirm');
    expect(attachProblem(err(409, 'REEL_DUPLICATE_IN_OBJECTIVE')).kind).toBe('confirm');
  });
  it('a deleted post, a deleted objective and a post that is no longer a draft mean choose another', () => {
    expect(attachProblem(err(404, 'NOT_FOUND', 'Post not found'))).toMatchObject({ kind: 'gone' });
    expect(attachProblem(err(404, 'NOT_FOUND', 'Objective not found')).text).toContain('objective was deleted');
    expect(attachProblem(err(409, 'INVALID_STATE', 'Post is approved; it can only change while it is a draft'))).toMatchObject({ kind: 'gone' });
  });
  it('an unknown answer keeps the server words, or a plain line when there are none', () => {
    expect(attachProblem(err(422, 'REEL_INVALID', 'A Reel must be 3 to 90 seconds.')).text).toBe('A Reel must be 3 to 90 seconds.');
    expect(attachProblem(err(0, 'NETWORK', 'No connection, or the server was busy.')).text).toContain('No connection');
    expect(attachProblem(null).text).toBeTruthy();
  });
  it('the page asks again with ?confirm=1 and holds back the call for a post that holds another Reel', () => {
    expect(objectiveReelPath(O, I, false)).toBe(`/campaigns/v1/objectives/${O}/items/${I}/reel`);
    expect(objectiveReelPath(O, I, true)).toBe(`/campaigns/v1/objectives/${O}/items/${I}/reel?confirm=1`);
  });
});

describe('Post this Reel from a Reel page', () => {
  it('finds objectives by name, goal or id', () => {
    const o = { id: O, name: 'Spring signups', goal_statement: 'Fill U10 teams' };
    expect(objectiveMatches(o, '')).toBe(true);
    expect(objectiveMatches(o, ' SPRING ')).toBe(true);
    expect(objectiveMatches(o, 'u10')).toBe(true);
    expect(objectiveMatches(o, O.slice(0, 8))).toBe(true);
    expect(objectiveMatches(o, 'fall')).toBe(false);
  });
  it('has search, New objective, show more and a spinner on every slow click', () => {
    const t = src('objective/ReelToObjective.tsx');
    expect(t).toContain('aria-label="Search objectives"');
    expect(t).toContain('>New objective<');
    expect(t).toContain('Show more objectives');
    expect(t).toContain('focusCaptionSoon(document, window.location, item.id)');
    expect(t).toContain('busyLabel="Adding…"');
    expect(t).toContain('busyLabel="Making…"');
  });
  it('shows no consent text and sets no width cap', () => {
    for (const f of ['ReelDetail.tsx', 'objective/ReelToObjective.tsx']) {
      expect(src(f)).not.toMatch(/consent/i);
      expect(src(f)).not.toMatch(/max-w-(2xl|3xl|4xl|5xl|6xl|7xl)/);
    }
  });
});

describe('the caption gets the cursor on the post', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const doc = (box: { focus: jest.Mock; disabled?: boolean } | null, active: { tagName: string } | null = null, ready = () => true) =>
    ({ activeElement: active, querySelector: (s: string) => (ready() && s === 'main textarea' ? box : null) }) as unknown as Document;

  it('waits for the post to load, then focuses the caption once', () => {
    const box = { focus: jest.fn() };
    let loaded = false;
    const loc = { search: `?id=${O}&tab=posts&item=${I}` };
    focusCaptionSoon(doc(box, null, () => loaded), loc, I);
    jest.advanceTimersByTime(600);
    expect(box.focus).not.toHaveBeenCalled();
    loaded = true;
    jest.advanceTimersByTime(300);
    jest.advanceTimersByTime(3000);
    expect(box.focus).toHaveBeenCalledTimes(1);
  });
  it('waits while the address is not the post yet, and never focuses a different post', () => {
    const box = { focus: jest.fn() };
    const loc = { search: '?id=x' };
    focusCaptionSoon(doc(box), loc, I);
    jest.advanceTimersByTime(2000);
    expect(box.focus).not.toHaveBeenCalled();
    loc.search = `?item=${I}`;
    jest.advanceTimersByTime(300);
    expect(box.focus).toHaveBeenCalledTimes(1);
  });
  it('leaves a field the person already clicked into, and gives up after 8 s', () => {
    const box = { focus: jest.fn() };
    focusCaptionSoon(doc(box, { tagName: 'INPUT' }), { search: `?item=${I}` }, I);
    jest.advanceTimersByTime(1000);
    expect(box.focus).not.toHaveBeenCalled();
    const none = { focus: jest.fn() };
    focusCaptionSoon(doc(null), { search: `?item=${I}` }, I);
    jest.advanceTimersByTime(20_000);
    expect(none.focus).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
