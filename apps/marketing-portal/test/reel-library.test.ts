import type { ReelRenderSummary, ReelUsage } from '../lib/api';
import { alreadyPosted, badgesFor, deleteSheetText, matchesFilter, reelMusic, reelTitle, reelsRedirect, repostWarning, visibleReels } from '../lib/reel-library';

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
