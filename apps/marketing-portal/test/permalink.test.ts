import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { safePermalink } from '../lib/permalink';
import OpenOnPlatform from '../components/measure/OpenOnPlatform';

describe('safePermalink', () => {
  it('allows https links on the platform host', () => {
    expect(safePermalink('instagram', 'https://www.instagram.com/p/AAA/')).toBe('https://www.instagram.com/p/AAA/');
    expect(safePermalink('facebook', 'https://www.facebook.com/1000/posts/55')).toBe('https://www.facebook.com/1000/posts/55');
    expect(safePermalink('facebook', 'https://m.facebook.com/reel/1')).toBe('https://m.facebook.com/reel/1');
  });
  it.each([
    ['facebook', 'http://www.facebook.com/x'],
    ['facebook', 'javascript:alert(1)'],
    ['facebook', 'https://facebook.com.evil.com/x'],
    ['facebook', 'https://evilfacebook.com/x'],
    ['facebook', 'https://www.instagram.com/p/AAA/'],
    ['instagram', 'https://www.facebook.com/x'],
    ['instagram', 'https://user:pw@www.instagram.com/p/A/'],
    ['instagram', 'https://www.instagram.com:8443/p/A/'],
    ['instagram', '/p/AAA/'],
    ['instagram', ''],
    ['youtube', 'https://www.youtube.com/watch?v=1'],
  ])('rejects %s %s', (platform, url) => {
    expect(safePermalink(platform, url)).toBeNull();
  });
  it('rejects null and undefined', () => {
    expect(safePermalink('instagram', null)).toBeNull();
    expect(safePermalink('instagram', undefined)).toBeNull();
  });
});

describe('OpenOnPlatform', () => {
  it('renders a new-tab link with the platform name', () => {
    const html = renderToStaticMarkup(createElement(OpenOnPlatform, { platform: 'instagram', permalink: 'https://www.instagram.com/p/AAA/' }));
    expect(html).toContain('href="https://www.instagram.com/p/AAA/"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Open on Instagram');
  });
  it('renders nothing without a safe link', () => {
    expect(renderToStaticMarkup(createElement(OpenOnPlatform, { platform: 'facebook', permalink: null }))).toBe('');
    expect(renderToStaticMarkup(createElement(OpenOnPlatform, { platform: 'facebook', permalink: 'https://evil.example/x' }))).toBe('');
  });
});
