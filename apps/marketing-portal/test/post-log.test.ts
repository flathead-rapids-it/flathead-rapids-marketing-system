import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PostLog from '../components/PostLog';
import type { ReelUsage } from '../lib/api';

const post = (over: Partial<ReelUsage['posts'][number]>): ReelUsage['posts'][number] => ({
  id: 'p1aaaaaa-2222-3333-4444-555566667777', campaign_id: 'c', channel: 'instagram', status: 'published', channel_post_id: null,
  permalink: 'https://instagram.com/reel/abc', error: null, caption: '', published_at: '2026-12-03T12:00:00Z', created_at: '2026-12-03T12:00:00Z', ...over,
});
const render = (posts: ReelUsage['posts']) => renderToStaticMarkup(createElement(PostLog, { usage: { campaigns: [], posts }, state: 'ready' }));

describe('Post log on a phone', () => {
  const html = render([post({}), post({ id: 'p2bbbbbb-0000', channel: 'facebook', status: 'failed', permalink: null, error: 'The video is too long.' })]);
  it('has one card per post under 640 px and the table from 640 px up', () => {
    expect(html).toContain('sm:hidden');
    expect(html).toContain('hidden overflow-x-auto sm:block');
    expect((html.match(/<li /g) ?? []).length).toBe(2);
  });
  it('makes the link a 44 px button and shows the error in the card', () => {
    expect(html).toContain('min-h-11 items-center');
    expect(html).toContain('Open on Instagram');
    expect(html).toContain('The video is too long.');
  });
  it('shows the short post ID with a Copy ID button for every post', () => {
    expect(html).toContain('>p1aaaaaa<');
    expect(html).toContain('title="p1aaaaaa-2222-3333-4444-555566667777"');
    expect((html.match(/aria-label="Copy post ID"/g) ?? []).length).toBe(4); // card + table row, two posts
  });
  it('says so when a test run sent nothing, and warns about an unknown result', () => {
    const h = render([post({ status: 'dry_run', permalink: null }), post({ id: 'p3', status: 'unknown', permalink: null })]);
    expect(h).toContain('Nothing was sent');
    expect(h).toContain('Do not post again until checked');
  });
  it('uses text colours that read on a dark page', () => {
    const h = render([post({ status: 'dry_run', permalink: null })]);
    expect(h).toContain('dark:text-neutral-400');
    expect(h).not.toContain('text-neutral-500');
  });
});
