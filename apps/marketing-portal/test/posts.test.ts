import * as P from '../lib/posts';
import { canDeletePost, deleteConfirmText, postLink } from '../lib/posts';

const acct = (roles: string[]) => ({ idTokenClaims: { roles } });
const live = { status: 'published' as const, channel_post_id: '1_2' };

describe('delete button', () => {
  it('shows to admins only', () => {
    expect(canDeletePost(acct(['admin']), live)).toBe(true);
    expect(canDeletePost(acct(['marketing_manager']), live)).toBe(false);
    expect(canDeletePost(acct([]), live)).toBe(false);
    expect(canDeletePost(null, live)).toBe(false);
  });
  it('shows for live posts only', () => {
    for (const status of ['deleted', 'failed', 'unknown', 'pending', 'dry_run'] as const) {
      expect(canDeletePost(acct(['admin']), { status, channel_post_id: '1_2' })).toBe(false);
    }
    expect(canDeletePost(acct(['admin']), { status: 'published', channel_post_id: null })).toBe(false);
  });
});

describe('confirm text', () => {
  it('names the channel', () => {
    expect(deleteConfirmText({ channel: 'instagram' })).toContain('Instagram');
    expect(deleteConfirmText({ channel: 'facebook' })).toContain('Facebook');
  });
});

describe('live link', () => {
  it('returns an https link for a published post', () => {
    expect(postLink({ status: 'published', permalink: 'https://www.instagram.com/p/ABC/' })).toBe('https://www.instagram.com/p/ABC/');
  });
  it('returns null when missing, deleted or not https', () => {
    expect(postLink({ status: 'published', permalink: null })).toBeNull();
    expect(postLink({ status: 'published' })).toBeNull();
    expect(postLink({ status: 'deleted', permalink: 'https://www.instagram.com/p/ABC/' })).toBeNull();
    expect(postLink({ status: 'published', permalink: 'javascript:alert(1)' })).toBeNull();
    expect(postLink({ status: 'published', permalink: 'not a url' })).toBeNull();
  });
});

describe('reel posts', () => {
  it('spots a reel post', () => {
    expect(P.isReelPost({ asset_variant_ids: [] })).toBe(true);
    expect(P.isReelPost({ asset_variant_ids: ['a'] })).toBe(false);
    expect(P.isReelPost({ asset_variant_ids: ['a'], reel_job: { phase: 'processing', polls: 1, last_status: null } })).toBe(true);
  });
  it('words the state', () => {
    expect(P.reelPostLabel({ status: 'pending', channel: 'instagram' })).toBe('Processing at Instagram');
    expect(P.reelPostLabel({ status: 'pending', channel: 'facebook', reel_job: { phase: 'publishing', polls: 3, last_status: null } })).toBe('Publishing on Facebook');
    expect(P.reelPostLabel({ status: 'published', channel: 'instagram' })).toBe('Published');
    expect(P.reelPostLabel({ status: 'failed', channel: 'instagram' })).toBe('Failed');
    expect(P.reelPostLabel({ status: 'dry_run', channel: 'instagram' })).toBe('Practice run');
  });
  it('refreshes only while a reel is pending', () => {
    expect(P.reelPostsBusy([{ status: 'pending', asset_variant_ids: [] }])).toBe(true);
    expect(P.reelPostsBusy([{ status: 'pending', asset_variant_ids: ['a'] }])).toBe(false);
    expect(P.reelPostsBusy([{ status: 'published', asset_variant_ids: [] }])).toBe(false);
  });
});

describe('address bar state', () => {
  it('accepts only real statuses', () => {
    expect(P.statusParam('failed', ['published', 'failed'])).toBe('failed');
    expect(P.statusParam('nope', ['published', 'failed'])).toBe('');
    expect(P.statusParam(null, ['failed'])).toBe('');
  });
  it('turns ?page= into a 0-based index and back', () => {
    expect(P.pageIndex('3')).toBe(2);
    expect(P.pageIndex('1')).toBe(0);
    expect(P.pageIndex('0')).toBe(0);
    expect(P.pageIndex('abc')).toBe(0);
    expect(P.pageIndex(null)).toBe(0);
    expect(P.pageParamValue(0)).toBeNull();
    expect(P.pageParamValue(2)).toBe('3');
  });
});
