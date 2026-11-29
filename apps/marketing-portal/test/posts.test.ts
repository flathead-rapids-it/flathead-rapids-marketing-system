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
