import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

jest.mock('../components/Shell', () => ({ useApi: () => ({}) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SlideshowTimeline = require('../components/SlideshowTimeline').default;

const photos = [1, 2, 3].map((n) => ({ assetId: `a${n}`, variantId: `v${n}`, name: `P${n}`, thumbUrl: null }));
const html = () => renderToStaticMarkup(createElement(SlideshowTimeline, { photos, grid: null, offsetMs: 0, songUrl: null, volume: 1, onResult: () => undefined }));

describe('Timing panel without a beat grid', () => {
  it('offers one control for the length of every photo, in seconds', () => {
    const h = html();
    expect(h).toContain('Set every photo to the same length');
    expect(h).toContain('>2 s<');
    expect(h).toContain('>5 s<');
  });
  it('asks for the fade in seconds, not milliseconds', () => {
    const h = html();
    expect(h).toContain('Fade (seconds)');
    expect(h).not.toContain('Fade (ms)');
  });
});
