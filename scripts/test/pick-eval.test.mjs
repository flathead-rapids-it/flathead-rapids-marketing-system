import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baselines, csvCell, eventWindows, parseCsv, rng, setPlan, summarize, shuffle, MOODS } from '../lib/pick-eval.mjs';

const DAY = 86400000;
const T0 = Date.UTC(2026, 5, 1, 10);
const photos = (days, perDay) => days.flatMap((d) => Array.from({ length: perDay }, (_, i) => ({ id: `d${d}p${i}`, captured_at: T0 + d * DAY + i * 60000 })));

test('windows are days with enough photos, biggest first; weeks when too few days qualify', () => {
  const w = eventWindows([...photos([0, 1, 2, 3, 4, 5, 6], 16), ...photos([9], 3)]);
  assert.equal(w.unit, 'day');
  assert.equal(w.windows.length, 7);
  const few = eventWindows(photos([0, 1, 2, 8, 9, 10, 15, 16, 17, 22, 23, 24], 6));
  assert.equal(few.unit, 'week');
  assert.ok(few.windows.length >= 3);
});

test('a small library with no busy day or week becomes one window', () => {
  const small = eventWindows(photos([0, 10, 20, 30, 40, 50, 60, 70], 2));
  assert.equal(small.unit, 'all');
  assert.equal(small.windows.length, 1);
  assert.equal(small.windows[0].items.length, 16);
  assert.deepEqual(eventWindows(photos([0], 3)).windows, []);
});

test('20 sets use every mood and at least 6 windows when 7 exist', () => {
  const windows = Array.from({ length: 7 }, (_, i) => ({ key: `w${i}`, items: [] }));
  const plan = setPlan(windows, 20);
  assert.equal(plan.length, 20);
  assert.deepEqual(new Set(plan.map((s) => s.mood)), new Set(MOODS));
  assert.ok(new Set(plan.map((s) => s.window.key)).size >= 6);
  assert.deepEqual(setPlan([]), []);
  // With 6 windows (a multiple of 3) a window still meets more than one mood.
  const six = setPlan(windows.slice(0, 6), 20);
  assert.ok(new Set(six.filter((s) => s.window.key === 'w0').map((s) => s.mood)).size > 1);
});

test('baselines: random is repeatable for a seed, newest is the latest photos', () => {
  const items = photos([0], 20);
  const a = baselines(items, 10, rng(1));
  const b = baselines(items, 10, rng(1));
  assert.deepEqual(a, b);
  assert.equal(a.random.length, 10);
  assert.deepEqual(a.newest, items.slice(10).reverse().map((p) => p.id));
  assert.deepEqual([...shuffle([1, 2, 3, 4], rng(2))].sort(), [1, 2, 3, 4]);
});

test('csv round trip with quotes and commas', () => {
  const text = ['set,sheet,note', `s01,A,${csvCell('two, "quoted"')}`, 's02,B,'].join('\n');
  const rows = parseCsv(text);
  assert.equal(rows[0].note, 'two, "quoted"');
  assert.equal(rows[1].note, '');
});

test('summary checks the pass bar and compares with the baselines', () => {
  const key = { sheets: [
    { set: 's01', sheet: 'A', kind: 'picker' }, { set: 's01', sheet: 'B', kind: 'random' }, { set: 's01', sheet: 'C', kind: 'newest' },
    { set: 's02', sheet: 'A', kind: 'random' }, { set: 's02', sheet: 'B', kind: 'picker' }, { set: 's02', sheet: 'C', kind: 'newest' },
  ] };
  const r = (set, sheet, ms, post, over = 'no') => ({ set, sheet, make_sense_1_5: String(ms), fits_mood_1_5: '4', child_over_shown_yes_no: over, post_it_yes_after_1_swap_no: post });
  const s = summarize([r('s01', 'A', 5, 'yes'), r('s01', 'B', 2, 'no'), r('s01', 'C', 3, 'after 1 swap'), r('s02', 'B', 4, 'after_1_swap'), r('s02', 'A', 3, 'no'), r('s02', 'C', '', '')], key);
  assert.equal(s.by.picker.rated, 2);
  assert.equal(s.by.picker.mean_make_sense, 4.5);
  assert.equal(s.by.picker.postable_share, 1);
  assert.equal(s.unrated, 1);
  assert.deepEqual(s.pass, { make_sense_4: true, postable_70: true, no_over_shown: true, beats_random: true, beats_newest: true });
  const bad = summarize([r('s01', 'A', 5, 'yes', 'yes')], key);
  assert.equal(bad.pass.no_over_shown, false);
  assert.equal(summarize([], key).pass, null);
});
