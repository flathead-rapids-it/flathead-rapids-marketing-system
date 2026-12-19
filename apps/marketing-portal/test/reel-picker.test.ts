import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReelRenderSummary } from '../lib/api';
import { tileReason, tileState } from '../lib/reel-library';
import { isPickOpen, matchesSearch, mergeFresh, parsePickFilter, pickerEmpty, pickerRows, selectable, usedInLabel } from '../lib/reel-picker';
import ReelCard from '../components/reel/ReelCard';

const row = (over: Partial<ReelRenderSummary> = {}): ReelRenderSummary => ({ id: 'abcdef12-3456', kind: 'slideshow', status: 'complete', error: null, created_at: '2026-12-03T10:00:00Z', duration_ms: 9000, ...over });
const sum = (published = 0) => ({ published: { facebook: published, instagram: 0 }, dry_run: 0, failed: 0, unknown: 0, last_posted_at: null });

describe('tileState', () => {
  it('ready for a finished Reel of a good length', () => expect(tileState(row())).toBe('ready'));
  it('making for anything not complete or failed', () => expect(tileState(row({ status: 'processing' as never }))).toBe('making'));
  it('failed', () => expect(tileState(row({ status: 'failed' }))).toBe('failed'));
  it('hidden wins over failed', () => expect(tileState(row({ status: 'failed', archived_at: '2026-12-01T00:00:00Z' }))).toBe('hidden'));
  it('wrong size when too short, too long or not 1080x1920', () => {
    expect(tileState(row({ duration_ms: 2999 }))).toBe('wrong_size');
    expect(tileState(row({ duration_ms: 90001 }))).toBe('wrong_size');
    expect(tileState(row({ width: 1920, height: 1080 }))).toBe('wrong_size');
    expect(tileState(row({ width: 1080, height: 1920, duration_ms: 3000 }))).toBe('ready');
  });
  it('size is not checked when Studio sends none', () => expect(tileState(row({ duration_ms: null }))).toBe('ready'));
});

describe('selectable and reasons', () => {
  it('only a ready Reel can be chosen', () => {
    expect(selectable(row())).toBe(true);
    for (const r of [row({ status: 'failed' }), row({ status: 'processing' as never }), row({ duration_ms: 1000 }), row({ archived_at: 'x' })]) expect(selectable(r)).toBe(false);
  });
  it('a ready Reel has no reason; each other has one', () => {
    expect(tileReason(row())).toBeNull();
    expect(tileReason(row({ status: 'failed', error: 'Out of memory.' }))).toBe('Out of memory.');
    expect(tileReason(row({ status: 'failed' }))).toMatch(/did not finish/);
    expect(tileReason(row({ duration_ms: 1500 }))).toMatch(/3 to 90 seconds. This one is 1.5/);
    expect(tileReason(row({ width: 720, height: 1280 }))).toMatch(/1080x1920. This one is 720x1280/);
    expect(tileReason(row({ status: 'processing' as never }))).toMatch(/Still making/);
    expect(tileReason(row({ archived_at: 'x' }))).toMatch(/Hidden/);
  });
});

describe('search and filter', () => {
  const a = row({ id: 'aaaa1111-0000', title: 'Spring tryouts', audio_title: 'Sunrise', audio_artist: 'Kay' });
  const b = row({ id: 'bbbb2222-0000', status: 'failed' });
  const c = row({ id: 'cccc3333-0000', status: 'processing' as never });
  const d = row({ id: 'dddd4444-0000', archived_at: '2026-12-01T00:00:00Z' });
  const e = row({ id: 'eeee5555-0000', posts: sum(1) });
  const all = [a, b, c, d, e];
  const ids = (f: Parameters<typeof pickerRows>[1], q = '') => pickerRows(all, f, q).map((r) => r.id[0]);
  it('searches title, music and ID', () => {
    expect(matchesSearch(a, 'tryouts')).toBe(true);
    expect(matchesSearch(a, 'SUNRISE')).toBe(true);
    expect(matchesSearch(a, 'kay')).toBe(true);
    expect(matchesSearch(a, 'aaaa1111-0000')).toBe(true);
    expect(matchesSearch(a, 'nope')).toBe(false);
    expect(matchesSearch(a, '  ')).toBe(true);
  });
  it('hides hidden Reels except under Hidden', () => {
    expect(ids('all')).toEqual(['a', 'b', 'c', 'e']);
    expect(ids('hidden')).toEqual(['d']);
  });
  it('state and posted filters', () => {
    expect(ids('ready')).toEqual(['a', 'e']);
    expect(ids('making')).toEqual(['c']);
    expect(ids('failed')).toEqual(['b']);
    expect(ids('posted')).toEqual(['e']);
    expect(ids('not_posted')).toEqual(['a', 'b', 'c']);
  });
  it('filter and search combine', () => expect(ids('ready', 'tryouts')).toEqual(['a']));
});

describe('url state', () => {
  it('parses the filter, falling back to all', () => {
    expect(parsePickFilter('making')).toBe('making');
    expect(parsePickFilter('bogus')).toBe('all');
    expect(parsePickFilter(null)).toBe('all');
  });
  it('only ?pick=reel opens', () => {
    expect(isPickOpen('reel')).toBe(true);
    expect(isPickOpen('photo')).toBe(false);
    expect(isPickOpen(null)).toBe(false);
  });
});

describe('labels and empty text', () => {
  it('In N posts', () => {
    expect(usedInLabel(0)).toBeNull();
    expect(usedInLabel(undefined)).toBeNull();
    expect(usedInLabel(1)).toBe('In 1 post');
    expect(usedInLabel(3)).toBe('In 3 posts');
  });
  it('empty messages', () => {
    expect(pickerEmpty(0, 0, false, false)).toBe('No Reels yet.');
    expect(pickerEmpty(0, 0, true, false)).toBeNull();
    expect(pickerEmpty(5, 0, true, false)).toMatch(/Show older/);
    expect(pickerEmpty(5, 0, false, true)).toBe('No Reels match your search.');
    expect(pickerEmpty(5, 0, false, false)).toBe('No Reels match this filter.');
    expect(pickerEmpty(5, 2, false, false)).toBeNull();
  });
});

describe('mergeFresh', () => {
  it('updates a loaded Reel in place and puts new ones first', () => {
    const cur = [row({ id: 'b', status: 'processing' as never }), row({ id: 'a' })];
    const out = mergeFresh(cur, [row({ id: 'n' }), row({ id: 'b' })]);
    expect(out.map((r) => r.id)).toEqual(['n', 'b', 'a']);
    expect(out[1].status).toBe('complete');
  });
});

describe('ReelCard', () => {
  const html = (r: ReelRenderSummary, props = {}) => renderToStaticMarkup(createElement(ReelCard, { r, ...props }));
  it('library mode shows a badge only for making and failed', () => {
    expect(html(row())).not.toMatch(/Ready/);
    expect(html(row({ status: 'failed' }))).toMatch(/Failed to make/);
    expect(html(row({ status: 'processing' as never }))).toMatch(/Making now/);
  });
  it('picker mode shows every state and the used-in line', () => {
    expect(html(row(), { states: true })).toMatch(/Ready/);
    expect(html(row({ duration_ms: 1000 }), { states: true })).toMatch(/Wrong size/);
    expect(html(row({ used_in: 2 }), { states: true, usedIn: true })).toMatch(/In 2 posts/);
    expect(html(row({ used_in: 2 }))).not.toMatch(/In 2 posts/);
  });
});
