import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

jest.mock('../components/Shell', () => ({ useApi: () => ({}) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ReelTrim = require('../components/ReelTrim').default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const VideoBeatPlan = require('../components/beat/VideoBeatPlan').default;

describe('Video Timing step', () => {
  it('tells the person the trim player is silent and where the song plays', () => {
    const h = renderToStaticMarkup(createElement(ReelTrim, { asset: { view_url: 'https://x/v.mp4', poster_url: null }, onResult: () => undefined }));
    expect(h).toContain('This player has no sound');
    expect(h).toContain('Suggest speed changes');
  });
  it('keeps the play button one width for both labels', () => {
    const h = renderToStaticMarkup(createElement(ReelTrim, { asset: { view_url: 'https://x/v.mp4', poster_url: null }, onResult: () => undefined }));
    expect(h).toContain('min-w-52');
  });
  it('the suggest button is disabled until the video length is known and has a fixed width', () => {
    const grid = { beats_ms: [0, 500], downbeats: [0], confidence: { label: 'high', overall: 1 } };
    const h = renderToStaticMarkup(createElement(VideoBeatPlan, { grid, offsetMs: 0, durationMs: null, value: null, onPlan: () => undefined, videoUrl: null, crop: null, songUrl: null, volume: 1 }));
    expect(h).toMatch(/<button[^>]*disabled[^>]*min-w-48[^>]*>|<button[^>]*min-w-48[^>]*disabled/);
    expect(h).toContain('Suggest speed changes');
    expect(h).not.toContain('Working…');
  });
});
