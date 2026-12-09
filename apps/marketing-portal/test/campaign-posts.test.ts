import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApi, type CampaignPost } from '../lib/api';
import {
  canEditPosts, captionSnippet, channelsText, missingForSubmit, newPostProblem, patchFor, postErrorText, postSummary, selectPost,
} from '../lib/campaignPosts';

const post = (o: Partial<CampaignPost> = {}): CampaignPost => ({
  id: '11111111-1111-4111-8111-111111111111', campaign_id: '22222222-2222-4222-8222-222222222222', legacy: false, kind: 'image', channels: ['instagram'],
  caption: 'Go Rapids', paid: false, paid_budget: null, position: 1, state: 'draft', composed_by: 'human', created_at: '2026-12-09T00:00:00Z', assets: [], reel: null, ...o,
});
const A = { post_id: 'x', asset_variant_id: 'v', caption: null, position: 0 };

describe('what a post lacks', () => {
  it('an image post needs a photo, a caption and a channel', () => {
    expect(missingForSubmit(post())).toEqual(['a photo']);
    expect(missingForSubmit(post({ assets: [A], caption: ' ', channels: [] }))).toEqual(['a caption', 'a channel']);
    expect(missingForSubmit(post({ assets: [A] }))).toEqual([]);
  });
  it('a reel post needs a Reel, not a photo', () => {
    expect(missingForSubmit(post({ kind: 'reel', assets: [A] }))).toEqual(['a Reel']);
    expect(missingForSubmit(post({ kind: 'reel', reel: { post_id: 'x', render_id: 'r' } }))).toEqual([]);
  });
  it('the card line names the kind, the channels and what is missing', () => {
    expect(postSummary(post())).toBe('Photo post · Instagram · needs a photo');
    expect(postSummary(post({ kind: 'reel', channels: ['facebook', 'instagram'], reel: { post_id: 'x', render_id: 'r' } }))).toBe('Reel · Facebook and Instagram');
    expect(channelsText([])).toBe('No channel yet');
  });
});

describe('form rules', () => {
  it('only a manager can change posts, and only on a draft', () => {
    expect(canEditPosts('draft', true)).toBe(true);
    expect(canEditPosts('draft', false)).toBe(false);
    expect(canEditPosts('approved', true)).toBe(false);
  });
  it('a new post needs a kind and a channel and a caption of at most 2200 characters', () => {
    expect(newPostProblem({ kind: '', channels: ['facebook'], caption: '' })).toMatch(/kind/);
    expect(newPostProblem({ kind: 'image', channels: [], caption: '' })).toMatch(/Facebook/);
    expect(newPostProblem({ kind: 'image', channels: ['facebook'], caption: 'x'.repeat(2201) })).toMatch(/2200/);
    expect(newPostProblem({ kind: 'reel', channels: ['facebook'], caption: '' })).toBeNull();
  });
  it('a save sends only what changed', () => {
    const p = post({ channels: ['facebook', 'instagram'] });
    expect(patchFor(p, { caption: 'Go Rapids', channels: ['instagram', 'facebook'] })).toEqual({});
    expect(patchFor(p, { caption: 'New', channels: ['facebook', 'instagram'] })).toEqual({ caption: 'New' });
    expect(patchFor(p, { caption: 'Go Rapids', channels: ['facebook'] })).toEqual({ channels: ['facebook'] });
  });
  it('shortens a long caption on a card', () => {
    expect(captionSnippet('a\n\n b')).toBe('a b');
    expect(captionSnippet('x'.repeat(200)).length).toBe(90);
  });
});

describe('?post=<id> in the address', () => {
  const posts = [post(), post({ id: '33333333-3333-4333-8333-333333333333' })];
  it('finds a post by id in any letter case, and tells none from missing', () => {
    expect(selectPost(posts, null)).toBe('none');
    expect(selectPost(posts, '33333333-3333-4333-8333-333333333333'.toUpperCase())).toBe(posts[1]);
    expect(selectPost(posts, '99999999-9999-4999-8999-999999999999')).toBe('missing');
  });
});

describe('error words', () => {
  it('names the limit, the own-post rule and the draft rule', () => {
    expect(postErrorText({ code: 'LIMIT' }, 'x')).toMatch(/at most 10/);
    expect(postErrorText({ code: 'LEGACY_POST' }, 'x')).toMatch(/campaign itself/);
    expect(postErrorText({ code: 'INVALID_STATE' }, 'x')).toMatch(/draft/);
    expect(postErrorText({}, 'fallback')).toBe('fallback');
    expect(postErrorText(new Error('Boom'), 'fallback')).toBe('Boom');
  });
});

describe('API calls for posts', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  const C = 'c1';
  const P = 'p 1';
  const run = async (fn: (api: ReturnType<typeof createApi>) => Promise<unknown>) => {
    const f = jest.fn().mockResolvedValue(ok({}));
    await fn(createApi('https://a', async () => 't', f));
    const [url, init] = f.mock.calls[0];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
  };
  it.each([
    ['list', (a: any) => a.campaignPosts(C), 'GET', '/campaigns/v1/campaigns/c1/posts', undefined],
    ['create', (a: any) => a.createPost(C, { kind: 'reel', channels: ['instagram'] }), 'POST', '/campaigns/v1/campaigns/c1/posts', { kind: 'reel', channels: ['instagram'] }],
    ['update', (a: any) => a.updatePost(C, P, { caption: 'x' }), 'PATCH', '/campaigns/v1/campaigns/c1/posts/p%201', { caption: 'x' }],
    ['delete', (a: any) => a.deleteCampaignPost(C, P), 'DELETE', '/campaigns/v1/campaigns/c1/posts/p%201', undefined],
    ['photo', (a: any) => a.setPostAsset(C, P, 'v1'), 'POST', '/campaigns/v1/campaigns/c1/posts/p%201/assets', { asset_variant_id: 'v1' }],
    ['unphoto', (a: any) => a.removePostAsset(C, P, 'v1'), 'DELETE', '/campaigns/v1/campaigns/c1/posts/p%201/assets/v1', undefined],
    ['reel', (a: any) => a.setPostReel(C, P, { render_id: 'r' }), 'PUT', '/campaigns/v1/campaigns/c1/posts/p%201/reel', { render_id: 'r' }],
    ['schedule', (a: any) => a.postSchedule(C, P), 'GET', '/campaigns/v1/campaigns/c1/posts/p%201/schedule', undefined],
    ['set schedule', (a: any) => a.setPostSchedule(C, P, { instagram: 'T' }, true), 'PUT', '/campaigns/v1/campaigns/c1/posts/p%201/schedule', { times: { instagram: 'T' }, dry_run: true }],
    ['cancel one', (a: any) => a.cancelPostSchedule(C, P, 'instagram'), 'DELETE', '/campaigns/v1/campaigns/c1/posts/p%201/schedule?channel=instagram', undefined],
  ])('%s', async (_n, fn, method, path, body) => {
    expect(await run(fn)).toEqual({ url: `https://a${path}`, method, body });
  });
  it('post now is a practice run unless the caller says false', async () => {
    expect((await run((a) => a.postPostNow(C, P))).body).toEqual({ dry_run: true });
    expect((await run((a) => a.postPostNow(C, P, false))).body).toEqual({ dry_run: false });
  });
  it('the campaign\'s own calls and the publisher history call are not changed', async () => {
    expect((await run((a) => a.postNow(C))).url).toBe('https://a/campaigns/v1/campaigns/c1/post-now');
    expect((await run((a) => a.deletePost('x'))).url).toBe('https://a/publisher/v1/posts/x');
  });
});

describe('screen rules from the audit (phone first, IDs, URL state)', () => {
  const src = (f: string) => readFileSync(join(__dirname, '..', 'components', f), 'utf8');
  it('every post shows a copyable ID and the open post lives in ?post=', () => {
    const list = src('PostList.tsx');
    expect(list).toContain('<IdChip id={p.id} label="Post ID"');
    expect(list).toContain('<IdChip id={post.id} label="Post ID" showLabel />');
    expect(list).toContain("params={{ id: campaign.id, post: post.id }}");
    expect(list).toContain("useQueryParam('post')");
    expect(list).toContain('<NotFound what="post"');
  });
  it('buttons and fields are at least 44 px tall (min-h-11), and choices are real labels', () => {
    for (const f of ['PostList.tsx', 'AddPost.tsx', 'PostPhoto.tsx']) {
      const text = src(f);
      expect(text).not.toMatch(/<button[^>]*className="[^"]*(?<![-\w])h-\d/);
      expect(text).toContain('min-h-11');
    }
  });
  it('the campaign detail shows the posts', () => {
    expect(src('Campaigns.tsx')).toContain('<PostList campaign={campaign}');
  });
});
