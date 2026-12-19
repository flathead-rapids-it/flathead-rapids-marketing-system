import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReelRenderSummary } from '../lib/api';
import { tileReason, tileState } from '../lib/reel-library';
import { CLOSE_PICKER, gridMove, loadPickerPage, isPickOpen, joinPages, matchesSearch, pickQueries, mergeFresh, parsePickFilter, pickerEmpty, pickerRows, selectable, usedInLabel } from '../lib/reel-picker';
import ReelCard from '../components/reel/ReelCard';
import { createApi } from '../lib/api';
import { readFileSync } from 'fs';
import { join } from 'path';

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
    expect(pickerEmpty(0, 0, false, '')).toBe('No Reels yet.');
    expect(pickerEmpty(0, 0, false, 'qqqq')).toBe('No Reel matches "qqqq".');
    expect(pickerEmpty(0, 0, false, '', true)).toBe('No Reels match this filter.');
    expect(pickerEmpty(0, 0, true, '')).toBeNull();
    expect(pickerEmpty(5, 0, true, '')).toMatch(/Show older/);
    expect(pickerEmpty(5, 0, false, 'x')).toBe('No Reel matches "x".');
    expect(pickerEmpty(5, 0, false, '', true)).toBe('No Reels match this filter.');
    expect(pickerEmpty(5, 2, false, '')).toBeNull();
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

describe('older pages for every chip', () => {
  const at = (id: string, d: number) => row({ id, created_at: `2026-12-${String(d).padStart(2, '0')}T00:00:00Z` });
  it('Making keeps one cursor per status and pages each back', async () => {
    const calls: unknown[][] = [];
    const api = {
      reelRenders: async (_n: number, before: string | null, o?: { status?: string }) => {
        calls.push([o?.status, before]);
        if (o?.status === 'pending') return before ? { data: [at('p0', 1)], next_cursor: null } : { data: [at('p1', 9)], next_cursor: 'cp' };
        return { data: [at('q1', 8)], next_cursor: null };
      },
    };
    const first = await loadPickerPage(api, 'making', '', null);
    expect(first.data.map((r) => r.id)).toEqual(['p1', 'q1']);
    expect(first.next).toEqual(['cp', null]);
    const more = await loadPickerPage(api, 'making', '', first.next);
    expect(more.data.map((r) => r.id)).toEqual(['p0']);
    expect(more.next).toEqual([null, null]);
    // processing had no older page, so it is not asked again
    expect(calls).toEqual([['pending', null], ['processing', null], ['pending', 'cp']]);
  });
  it('a single-call chip passes its cursor through', async () => {
    const reelRenders = jest.fn().mockResolvedValue({ data: [], next_cursor: 'c2' });
    const r = await loadPickerPage({ reelRenders }, 'failed', '', ['c1'], 20);
    expect(reelRenders).toHaveBeenCalledWith(20, 'c1', { status: 'failed', archived: false });
    expect(r.next).toEqual(['c2']);
  });
});

describe('gridMove', () => {
  const pos = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 0, y: 100 }];
  it('steps and stays at the edges', () => {
    expect(gridMove(pos, 0, 'ArrowLeft')).toBe(0);
    expect(gridMove(pos, 0, 'ArrowRight')).toBe(1);
    expect(gridMove(pos, 4, 'ArrowRight')).toBe(4);
    expect(gridMove(pos, 0, 'End')).toBe(4);
  });
  it('up and down keep the column, or take the nearest', () => {
    expect(gridMove(pos, 1, 'ArrowDown')).toBe(3);
    expect(gridMove(pos, 3, 'ArrowDown')).toBe(4);
    expect(gridMove(pos, 3, 'ArrowUp')).toBe(1);
    expect(gridMove(pos, 0, 'ArrowUp')).toBe(0);
  });
});

describe('picker bar is compact', () => {
  const src = readFileSync(join(__dirname, '../components/reel/ReelPicker.tsx'), 'utf8');
  it('is one row with the button; no separate warning line', () => {
    expect(src).toContain('data-pick-bar');
    expect(src).not.toContain('{warning && <p className="text-sm');
    const sheet = readFileSync(join(__dirname, '../components/PickerSheet.tsx'), 'utf8');
    expect(sheet).toContain('data-pick-bar');
    expect(sheet).toContain("e.key !== 'Tab'");
  });
  it('uses the shared sheet when opened with onClose', () => {
    expect(src).toContain('<PickerSheet title="Choose a Reel"');
    expect(src).toContain('PickerSkeleton');
  });
});

describe('picker fixes (final check findings 2, 3, 6)', () => {
  const src = readFileSync(join(__dirname, '../components/reel/ReelPicker.tsx'), 'utf8');
  it('shows the typed error message from onUse (2)', () => {
    expect(src).toContain("setUseError((e instanceof Error && e.message) || 'Could not use this Reel.')");
  });
  it('closing removes pick, rq and rf (3)', () => {
    expect(CLOSE_PICKER).toEqual({ pick: null, rq: null, rf: null });
    expect(src).toContain('setParams(CLOSE_PICKER');
  });
  it('each chip asks Studio to filter (6)', () => {
    expect(pickQueries('all', '')).toEqual([{ archived: false }]);
    expect(pickQueries('failed', 'camp')).toEqual([{ q: 'camp', status: 'failed', archived: false }]);
    expect(pickQueries('ready', '')).toEqual([{ status: 'complete', archived: false }]);
    expect(pickQueries('hidden', '')).toEqual([{ archived: true }]);
    expect(pickQueries('making', '').map((o) => o.status)).toEqual(['pending', 'processing']);
  });
  it('the list call sends status and archived', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}', headers: new Headers() });
    const api = createApi('https://a', async () => 't', f);
    await api.reelRenders(20, null, { status: 'failed', archived: false });
    await api.reelRenders(20, null, { archived: true });
    await api.reelRenders(20, null);
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      'https://a/studio/v1/reels?limit=20&status=failed&archived=0',
      'https://a/studio/v1/reels?limit=20&archived=1',
      'https://a/studio/v1/reels?limit=20',
    ]);
  });
  it('joins the making answers newest first without repeats', () => {
    const a = row({ id: 'a', created_at: '2026-12-01T00:00:00Z' });
    const b = row({ id: 'b', created_at: '2026-12-02T00:00:00Z' });
    expect(joinPages([[a], [b, a]]).map((r) => r.id)).toEqual(['b', 'a']);
  });
});
