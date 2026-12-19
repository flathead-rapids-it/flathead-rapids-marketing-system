import { addToCaption, bulkEditPatch, parseShift, planShift, resultText, runEach, splitDrafts, submitAll, submitText, type SimpleRow } from '../lib/bulkItems';
import { CAPTION_MAX, type Item } from '../lib/objectives';

const row = (channel: 'facebook' | 'instagram', scheduled_at: string, over: Partial<SimpleRow> = {}): SimpleRow => ({ channel, scheduled_at, state: 'scheduled', dry_run: true, ...over });
const NOW = Date.parse('2027-03-01T12:00:00Z');

describe('planShift', () => {
  it('moves each channel one day and keeps the mode', () => {
    const p = planShift([row('facebook', '2027-03-10T16:00:00Z'), row('instagram', '2027-03-10T17:00:00Z')], 1, NOW);
    expect(p).toEqual({ ok: true, dryRun: true, times: { facebook: '2027-03-11T16:00:00.000Z', instagram: '2027-03-11T17:00:00.000Z' } });
  });
  it('keeps the Denver clock time across the March 14 2027 clock change', () => {
    // 10:00 MST on Mar 13 is 17:00Z. One day later 10:00 MDT is 16:00Z.
    const p = planShift([row('facebook', '2027-03-13T17:00:00Z')], 1, NOW);
    expect(p.ok && p.times.facebook).toBe('2027-03-14T16:00:00.000Z');
  });
  it('keeps a real post real, never turns a test-run row into a real one', () => {
    expect(planShift([row('facebook', '2027-03-10T16:00:00Z', { dry_run: false })], 1, NOW)).toMatchObject({ ok: true, dryRun: false });
    expect(planShift([row('facebook', '2027-03-10T16:00:00Z', { dry_run: true })], 1, NOW)).toMatchObject({ ok: true, dryRun: true });
    expect(planShift([row('facebook', '2027-03-10T16:00:00Z'), row('instagram', '2027-03-10T16:00:00Z', { dry_run: false })], 1, NOW)).toMatchObject({ ok: false });
  });
  it('fails a row that would land under 5 minutes away', () => {
    expect(planShift([row('facebook', '2027-03-01T12:10:00Z')], -1, NOW)).toMatchObject({ ok: false, reason: expect.stringContaining('5 minutes') });
    expect(planShift([row('facebook', '2027-03-02T12:04:00Z')], -1, NOW)).toMatchObject({ ok: false });
    expect(planShift([row('facebook', '2027-03-02T12:05:00Z')], -1, NOW)).toMatchObject({ ok: true });
  });
  it('does not touch posts that are not waiting', () => {
    expect(planShift([], 1, NOW)).toMatchObject({ ok: false });
    expect(planShift([row('facebook', '2027-03-10T16:00:00Z', { state: 'done' })], 1, NOW)).toMatchObject({ ok: false });
    expect(planShift([row('facebook', '2027-03-10T16:00:00Z'), row('instagram', '2027-03-10T16:00:00Z', { state: 'cancelled' })], 1, NOW)).toMatchObject({ ok: true });
  });
});

describe('inputs', () => {
  it('parses the shift', () => {
    expect(parseShift('1')).toBe(1);
    expect(parseShift('-2')).toBe(-2);
    expect(['0', '', '1.5', 'x', '61'].map(parseShift)).toEqual([null, null, null, null, null]);
  });
  it('adds to a caption, respecting the limit', () => {
    expect(addToCaption('Hi', '#rapids')).toBe('Hi\n#rapids');
    expect(addToCaption('', '#rapids')).toBe('#rapids');
    expect(addToCaption('Hi', '  ')).toBeNull();
    expect(addToCaption('x'.repeat(CAPTION_MAX), 'y')).toBeNull();
  });
  it('splits drafts from the rest', () => {
    const s = splitDrafts([{ id: 'a', state: 'draft' }, { id: 'b', state: 'approved' }] as Item[]);
    expect(s.drafts.map((i) => i.id)).toEqual(['a']);
    expect(s.others.map((i) => i.id)).toEqual(['b']);
  });
});

describe('runs', () => {
  const name = (id: string) => id.toUpperCase();
  it('submitAll stops at the first failure and lists done and not done', async () => {
    const calls: string[] = [];
    const r = await submitAll(['a', 'b', 'c', 'd'], async (id) => { calls.push(id); if (id === 'c') throw new Error('Add a photo'); });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(r).toEqual({ done: ['a', 'b'], failed: { id: 'c', reason: 'Add a photo' }, notDone: ['d'] });
    expect(submitText(r, name)).toBe('Submitted: 2 posts. Stopped at C: Add a photo. Not submitted: D.');
  });
  it('submitAll with no failure', async () => {
    const r = await submitAll(['a'], async () => undefined);
    expect(r).toEqual({ done: ['a'], failed: null, notDone: [] });
    expect(submitText(r, name)).toBe('Submitted: 1 post.');
  });
  it('runEach goes on after a failure and reports it', async () => {
    const r = await runEach(['a', 'b', 'c'], async (id) => { if (id === 'b') throw new Error('too soon'); });
    expect(r.done).toEqual(['a', 'c']);
    expect(r.failed).toEqual([{ id: 'b', reason: 'too soon' }]);
    expect(resultText('Moved', r, name, 1)).toBe('Moved: 2 posts. 1 post skipped (not a draft). 1 post failed: B: too soon.');
  });
});

describe('M1: bulk edit sends the version', () => {
  it('adds expected_updated_at from the list row', () => {
    expect(bulkEditPatch({ caption: 'a', updated_at: '2027-03-01T12:00:00.000Z' }, ['facebook'], 'x')).toEqual({ channels: ['facebook'], caption: 'a\nx', expected_updated_at: '2027-03-01T12:00:00.000Z' });
  });
  it('omits it when the row has none, and returns null when the caption is too long', () => {
    expect(bulkEditPatch({ caption: 'a' }, ['facebook'], '')).toEqual({ channels: ['facebook'] });
    expect(bulkEditPatch({ caption: 'a'.repeat(CAPTION_MAX) }, [], 'x')).toBeNull();
  });
});
