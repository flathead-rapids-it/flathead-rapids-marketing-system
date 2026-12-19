import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item, ItemReel, ItemState } from '../lib/objectives';
import { POSTS_PAGE, chipCounts, isNarrowed, listPosts, matchesPost, parseChips, parsePages, parsePostSort, postsCountText, shownCount, sortPosts, toggleChip } from '../lib/objectiveItems';

const reel = (o: Partial<ItemReel> = {}): ItemReel => ({ item_id: 'i', render_id: 'r1', audio_id: null, audio_title: null, audio_artist: null, audio_duration_ms: null, audio_volume: null, video_volume: null, share_to_feed: true, cover_ms: null, is_ai_generated: false, ...o });
const item = (o: Partial<Item> = {}): Item => ({ id: 'i1', objective_id: 'o', objective_status: 'active', kind: 'image', channels: ['facebook'], caption: 'Hi', link_url: null, state: 'draft', rejected_reason: null, approved_by: null, created_at: '2026-01-01T00:00:00Z', assets: [{ asset_variant_id: 'v' } as never], reel: null, ...o });
const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

/** n posts with ids p0..p(n-1), created one minute apart, cycling states and channels. */
function many(n: number): Item[] {
  const states: ItemState[] = ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'removed'];
  return Array.from({ length: n }, (_, k) => item({
    id: `p${k}`, caption: `Caption number ${k}`, state: states[k % states.length], channels: k % 3 === 0 ? ['facebook', 'instagram'] : k % 3 === 1 ? ['facebook'] : ['instagram'],
    created_at: new Date(Date.UTC(2026, 0, 1, 0, k)).toISOString(),
  }));
}

describe('paging', () => {
  it.each([[0, 0], [5, 5], [60, 20], [300, 20]])('%i posts show %i on the first page', (n, first) => {
    expect(shownCount(1, n)).toBe(first);
  });
  it('each Show more opens 20 more and stops at the end', () => {
    expect(shownCount(2, 60)).toBe(2 * POSTS_PAGE);
    expect(shownCount(3, 60)).toBe(60);
    expect(shownCount(99, 60)).toBe(60);
    expect(shownCount(15, 300)).toBe(300);
  });
  it('?pn: bad values mean page 1, huge ones are capped', () => {
    for (const v of [null, '', 'x', '0', '-3']) expect(parsePages(v)).toBe(1);
    expect(parsePages('4')).toBe(4);
    expect(parsePages('99999')).toBe(100);
  });
});

describe('counts line', () => {
  it('says what is shown', () => {
    expect(postsCountText(0, 0, 0)).toBe('No posts yet.');
    expect(postsCountText(5, 5, 5)).toBe('5 posts');
    expect(postsCountText(1, 1, 1)).toBe('1 post');
    expect(postsCountText(20, 60, 60)).toBe('Showing 20 of 60 posts');
    expect(postsCountText(20, 40, 300)).toBe('40 of 300 match. Showing 20.');
    expect(postsCountText(0, 0, 300)).toBe('No match in 300 posts');
  });
});

describe('search', () => {
  const items = many(300);
  it('finds by caption, whole ID, state and channel words; ignores case and spaces', () => {
    expect(matchesPost(items[7], '  NUMBER 7 ')).toBe(true);
    expect(matchesPost(items[7], 'p7')).toBe(true);
    expect(matchesPost(items[7], 'zzz')).toBe(false);
    expect(listPosts(items, 'instagram', null, '').every((i) => i.channels.includes('instagram'))).toBe(true);
    expect(listPosts(items, 'waiting for approval', null, '').every((i) => i.state === 'pending_approval')).toBe(true);
  });
  it('no match gives an empty list', () => {
    expect(listPosts(items, 'nothing like this', null, '')).toEqual([]);
  });
  it('knows when the list is narrowed', () => {
    expect(isNarrowed('', null)).toBe(false);
    expect(isNarrowed('  ', 'bogus')).toBe(false);
    expect(isNarrowed('a', null)).toBe(true);
    expect(isNarrowed('', 'draft')).toBe(true);
  });
});

describe('chips', () => {
  it('?pf keeps known words in a fixed order and drops the rest', () => {
    expect(parseChips('instagram,draft,bogus,draft')).toEqual(['draft', 'instagram']);
    expect(parseChips(null)).toEqual([]);
  });
  it('pressing a chip adds it; pressing again removes it; the last one removes the param', () => {
    let pf = toggleChip(null, 'posted');
    expect(pf).toBe('posted');
    pf = toggleChip(pf, 'facebook');
    expect(pf).toBe('posted,facebook');
    pf = toggleChip(pf, 'posted');
    expect(pf).toBe('facebook');
    expect(toggleChip(pf, 'facebook')).toBeNull();
  });
  it('states in one group are OR, groups are AND', () => {
    const items = many(60);
    const got = listPosts(items, '', 'draft,rejected,instagram', '');
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((i) => ['draft', 'rejected'].includes(i.state) && i.channels.includes('instagram'))).toBe(true);
  });
  it('Needs media and Reel problem', () => {
    const items = [
      item({ id: 'a' }),
      item({ id: 'b', assets: [] }),
      item({ id: 'c', kind: 'reel', assets: [], reel: reel({ state: 'failed' }) }),
      item({ id: 'd', kind: 'reel', assets: [], reel: reel({ state: 'ready' }) }),
      item({ id: 'e', kind: 'reel', assets: [], reel: reel({ missing: true }) }),
    ];
    expect(listPosts(items, '', 'nomedia', '').map((i) => i.id)).toEqual(['b']);
    expect(listPosts(items, '', 'reelbad', '').map((i) => i.id)).toEqual(['c', 'e']);
  });
  it('counts each chip over all posts', () => {
    const c = chipCounts(many(60));
    expect(c.draft).toBe(10);
    expect(c.instagram + c.facebook).toBeGreaterThanOrEqual(60);
    expect(c.nomedia).toBe(0);
  });
  it('many failed Reels: the chip lists them all, and they sort first by "needs work"', () => {
    const items = [...many(40), ...Array.from({ length: 30 }, (_, k) => item({ id: `f${k}`, kind: 'reel', assets: [], state: 'draft', reel: reel({ state: 'failed' }) }))];
    expect(chipCounts(items).reelbad).toBe(30);
    expect(listPosts(items, '', 'reelbad', '')).toHaveLength(30);
    const top = sortPosts(items, 'attn').slice(0, 30);
    expect(top.every((i) => i.id.startsWith('f'))).toBe(true);
  });
});

describe('sort', () => {
  const items = many(10);
  it('plan order is the order given', () => expect(sortPosts(items, '')).toBe(items));
  it('newest and oldest use the created time', () => {
    expect(sortPosts(items, 'new')[0].id).toBe('p9');
    expect(sortPosts(items, 'old')[0].id).toBe('p0');
  });
  it('ties keep plan order', () => {
    const same = [item({ id: 'x' }), item({ id: 'y' }), item({ id: 'z' })];
    expect(sortPosts(same, 'new').map((i) => i.id)).toEqual(['x', 'y', 'z']);
  });
  it('does not change the list it was given', () => {
    const before = items.map((i) => i.id);
    sortPosts(items, 'new');
    expect(items.map((i) => i.id)).toEqual(before);
  });
  it('?ps: unknown means plan order', () => {
    expect(parsePostSort('bogus')).toBe('');
    expect(parsePostSort('attn')).toBe('attn');
  });
});

describe('the screen', () => {
  const tab = src('components/objective/ItemsTab.tsx');
  it('keeps to its own address parts', () => {
    for (const k of ['pq', 'pf', 'ps', 'pn']) expect(tab).toContain(`'${k}'`);
    for (const k of ['q', 'rq', 'rf', 'oq']) expect(tab).not.toMatch(new RegExp(`useQueryParam\\('${k}'\\)`));
    expect(tab).not.toMatch(/\{ (q|rq|rf|oq): /);
  });
  it('shows an ID with a copy button on every row, and Show more', () => {
    expect(tab).toContain('label="Copy ID"');
    expect(tab).toContain('Show more');
  });
  it('has no consent text', () => {
    expect(tab.toLowerCase()).not.toContain('consent');
  });
  it('has no width cap on the list', () => {
    expect(tab).not.toMatch(/max-w-(xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl)/);
  });
});
