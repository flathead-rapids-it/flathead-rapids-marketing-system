import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { waitView } from '../lib/wait';
import Wait from '../components/Wait';

describe('waitView', () => {
  it('is idle when nothing runs', () => {
    expect(waitView({ active: false, message: 'x' })).toEqual({ kind: 'idle' });
  });
  it('shows the message and how long it usually takes', () => {
    expect(waitView({ active: true, message: 'Finding the beats...', usually: 'About 15-20 s.' })).toEqual({ kind: 'waiting', text: 'Finding the beats… About 15-20 s.', progress: null });
  });
  it('clamps progress', () => {
    expect(waitView({ active: true, message: 'Saving', progress: 1.7 })).toMatchObject({ progress: 1 });
    expect(waitView({ active: true, message: 'Saving', progress: -1 })).toMatchObject({ progress: 0 });
    expect(waitView({ active: true, message: 'Saving', progress: NaN })).toMatchObject({ progress: null });
  });
  it('lets an error win over a running wait', () => {
    expect(waitView({ active: true, message: 'x', error: 'Broke' })).toEqual({ kind: 'error', text: 'Broke' });
  });
});

describe('<Wait>', () => {
  it('renders nothing when idle', () => {
    expect(renderToStaticMarkup(createElement(Wait, { active: false, message: 'x' }))).toBe('');
  });
  it('announces the wait politely and respects reduced motion', () => {
    const html = renderToStaticMarkup(createElement(Wait, { active: true, message: 'Finding the beats', usually: 'About 15-20 s.' }));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Finding the beats… About 15-20 s.');
    expect(html).toContain('motion-safe:animate-spin');
    expect(html).not.toMatch(/(?<!motion-safe:)animate-spin/);
  });
  it('shows an alert with Try again only when it can retry', () => {
    const withRetry = renderToStaticMarkup(createElement(Wait, { active: false, message: 'x', error: 'Could not read the beat.', onRetry: () => undefined }));
    expect(withRetry).toContain('role="alert"');
    expect(withRetry).toContain('Try again');
    expect(renderToStaticMarkup(createElement(Wait, { active: false, message: 'x', error: 'No.' }))).not.toContain('Try again');
  });
});
