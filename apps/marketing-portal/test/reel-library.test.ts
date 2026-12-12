import type { ReelRenderSummary, ReelUsage } from '../lib/api';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CopyButton from '../components/CopyButton';
import { alreadyPosted, badgesFor, clock, deleteSheetText, matchesFilter, reelLink, reelMusic, reelTitle, reelsRedirect, repostWarning, shortId, visibleReels } from '../lib/reel-library';

const sum = (over: Partial<NonNullable<ReelRenderSummary['posts']>> = {}) => ({ published: { facebook: 0, instagram: 0 }, dry_run: 0, failed: 0, unknown: 0, last_posted_at: null, ...over });
const row = (over: Partial<ReelRenderSummary> = {}): ReelRenderSummary => ({ id: 'r1', kind: 'slideshow', status: 'complete', error: null, created_at: '2026-12-03T10:00:00Z', duration_ms: 9000, ...over });
const post = (over: Partial<ReelUsage['posts'][number]>): ReelUsage['posts'][number] => ({ id: 'p', campaign_id: 'c', channel: 'instagram', status: 'published', channel_post_id: null, permalink: null, error: null, caption: '', published_at: '2026-12-03T12:00:00Z', created_at: '2026-12-03T12:00:00Z', ...over });

describe('badgesFor', () => {
  it('shows nothing before Studio sends post data', () => expect(badgesFor(row()).known).toBe(false));
  it('lists published channels and keeps dry runs apart', () => {
    expect(badgesFor(row({ posts: sum({ published: { facebook: 1, instagram: 2 }, dry_run: 1 }) }))).toEqual({ known: true, published: ['instagram', 'facebook'], dryRun: true, problem: false });
  });
  it('a dry run alone is not posted', () => expect(badgesFor(row({ posts: sum({ dry_run: 2 }) })).published).toEqual([]));
  it('failed and unknown are a problem', () => {
    expect(badgesFor(row({ posts: sum({ failed: 1 }) })).problem).toBe(true);
    expect(badgesFor(row({ posts: sum({ unknown: 1 }) })).problem).toBe(true);
  });
});

describe('filters', () => {
  const posted = row({ id: 'a', posts: sum({ published: { facebook: 1, instagram: 0 } }) });
  const dry = row({ id: 'b', posts: sum({ dry_run: 1 }) });
  const bad = row({ id: 'c', posts: sum({ failed: 1 }) });
  const broken = row({ id: 'd', status: 'failed' });
  const hidden = row({ id: 'e', archived_at: '2026-12-03T00:00:00Z' });
  const all = [posted, dry, bad, broken, hidden];
  const ids = (f: Parameters<typeof visibleReels>[1]) => visibleReels(all, f).map((r) => r.id);
  it('all hides archived Reels only', () => expect(ids('all')).toEqual(['a', 'b', 'c', 'd']));
  it('posted needs a real post', () => expect(ids('posted')).toEqual(['a']));
  it('not posted counts dry runs, not render failures', () => expect(ids('not_posted')).toEqual(['b', 'c']));
  it('failed includes render failures and post problems', () => expect(ids('failed')).toEqual(['c', 'd']));
  it('a Reel without post data is not posted', () => expect(matchesFilter(row(), 'not_posted')).toBe(true));
});

describe('titles', () => {
  it('uses the title, else the date', () => {
    expect(reelTitle(row({ title: ' Summer ride ' }))).toBe('Summer ride');
    expect(reelTitle(row())).toMatch(/^Reel of /);
  });
  it('joins music title and artist', () => {
    expect(reelMusic({ audio_title: 'Song', audio_artist: 'Band' })).toBe('Song · Band');
    expect(reelMusic({})).toBeNull();
  });
});

describe('reelsRedirect', () => {
  it('sends ?render to the detail page', () => expect(reelsRedirect('?render=abc')).toBe('/reels/view/?id=abc'));
  it('sends ?photo and ?video to the maker with the same query', () => {
    expect(reelsRedirect('?photo=p1')).toBe('/reels/new/?photo=p1');
    expect(reelsRedirect('?video=v1')).toBe('/reels/new/?video=v1');
  });
  it('stays on the library otherwise', () => {
    expect(reelsRedirect('')).toBeNull();
    expect(reelsRedirect('?x=1')).toBeNull();
  });
});

describe('repost warning', () => {
  it('is empty with no real post', () => expect(repostWarning({ posts: [post({ status: 'dry_run' })] })).toBeNull());
  it('names each posted channel once, newest', () => {
    const u = { posts: [post({ published_at: '2026-12-01T12:00:00Z', permalink: 'old' }), post({ permalink: 'new' }), post({ channel: 'facebook' })] };
    const d = alreadyPosted(u);
    expect(d.map((x) => x.channel).sort()).toEqual(['facebook', 'instagram']);
    expect(d.find((x) => x.channel === 'instagram')?.link).toBe('new');
    expect(repostWarning(u)).toMatch(/Instagram.*Facebook|Facebook.*Instagram/);
  });
  it('warns about an unknown result', () => expect(repostWarning({ posts: [post({ status: 'unknown' })] })).toMatch(/unknown/));
  it('is null while usage is not available', () => expect(repostWarning(null)).toBeNull());
});

describe('deleteSheetText', () => {
  it('offers hide for a posted Reel', () => expect(deleteSheetText('X', true, 1)).toMatch(/Hide it/));
  it('says what is lost and mentions campaigns', () => {
    expect(deleteSheetText('X', false, 0)).toMatch(/removed for good/);
    expect(deleteSheetText('X', false, 2)).toMatch(/2 campaigns use it/);
  });
});

describe('Reel ID and link', () => {
  const id = '8f3a2c71-9d4e-4b1a-a6c5-0e7f1d2b3c4a';
  it('shows the first 8 characters and links to the page that carries the full ID', () => {
    expect(shortId(id)).toBe('8f3a2c71');
    expect(reelLink('https://marketing.example.org', id)).toBe(`https://marketing.example.org/reels/view/?id=${id}`);
  });
  it('the old /reels/?render= link still lands on the same page URL', () => {
    expect(reelsRedirect(`?render=${id}`)).toBe(reelLink('', id));
  });
  it('a copy button has a 44 px target and a name that says what it copies, and an empty status line', () => {
    const html = renderToStaticMarkup(createElement(CopyButton, { text: id, label: 'Copy ID', what: 'Reel ID' }));
    expect(html).toContain('aria-label="Copy Reel ID"');
    expect(html).toContain('min-h-11');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('Copied');
  });
});

describe('clock', () => {
  it('formats minutes and seconds, and survives bad numbers', () => {
    expect(clock(83.4)).toBe('1:23');
    expect(clock(5)).toBe('0:05');
    expect(clock(NaN)).toBe('0:00');
    expect(clock(-3)).toBe('0:00');
  });
});

import { parseFilter, emptyMessage, RENDER_LABEL } from '../lib/reel-library';
describe('list URL and empty state', () => {
  it('reads ?filter= and ignores unknown values', () => {
    expect(parseFilter('failed')).toBe('failed');
    expect(parseFilter('posted')).toBe('posted');
    expect(parseFilter('nope')).toBe('all');
    expect(parseFilter(null)).toBe('all');
  });
  it('says none yet, no match, or look further when older pages remain', () => {
    expect(emptyMessage(0, 0, false, 20)).toMatch(/No Reels yet/);
    expect(emptyMessage(0, 0, true, 20)).toBeNull();
    expect(emptyMessage(20, 0, false, 20)).toBe('No Reels match this filter.');
    expect(emptyMessage(20, 0, true, 20)).toMatch(/None in the newest 20\. Show older Reels/);
    expect(emptyMessage(40, 0, true, 20)).toMatch(/newest 40/);
    expect(emptyMessage(20, 3, true, 20)).toBeNull();
  });
  it('has one label for a failed make', () => {
    expect(RENDER_LABEL.failed).toBe('Failed to make');
  });
});
