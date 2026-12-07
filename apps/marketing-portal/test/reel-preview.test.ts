import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReelPreviewPane, { editorLayoutFor } from '../components/ReelPreviewPane';
import { ApiError } from '../lib/api';
import { findPreview, type PreviewApi } from '../lib/reelPreview';

const none = () => new ApiError('No preview with music yet', 404, 'NO_PREVIEW');
const sleep = async () => undefined;

function fake(over: Partial<PreviewApi> = {}) {
  const calls: string[] = [];
  const api: PreviewApi = {
    reelPreviewUrl: async () => { calls.push('url'); return { url: 'https://signed/p.mp4' }; },
    copyAudio: async () => { calls.push('copy'); },
    makeReelPreview: async () => { calls.push('make'); },
    ...over,
  };
  return { api, calls };
}

describe('findPreview', () => {
  it('a Reel with no track has no preview and asks for nothing', async () => {
    const { api, calls } = fake();
    expect(await findPreview(api, 'r1', null, { sleep })).toBeNull();
    expect(calls).toEqual([]);
  });
  it('an existing preview is used at once, nothing is rebuilt', async () => {
    const { api, calls } = fake();
    expect(await findPreview(api, 'r1', '555', { sleep })).toBe('https://signed/p.mp4');
    expect(calls).toEqual(['url']);
  });
  it('an older Reel: stores the track, asks for a preview once, then waits for the file', async () => {
    let n = 0;
    const { api, calls } = fake({ reelPreviewUrl: async () => { calls.push('url'); if (++n < 3) throw none(); return { url: 'https://signed/p.mp4' }; } });
    expect(await findPreview(api, 'r1', '555', { sleep })).toBe('https://signed/p.mp4');
    expect(calls).toEqual(['url', 'copy', 'make', 'url', 'url']);
  });
  it('gives up quietly when the file never appears, and when Studio refuses', async () => {
    const never = fake({ reelPreviewUrl: async () => { throw none(); } });
    expect(await findPreview(never.api, 'r1', '555', { sleep, tries: 3 })).toBeNull();
    const refused = fake({ reelPreviewUrl: async () => { throw none(); }, makeReelPreview: async () => { throw new ApiError('x', 422, 'NO_TRACK_COPY'); } });
    expect(await findPreview(refused.api, 'r1', '555', { sleep })).toBeNull();
  });
  it('stops waiting when the page is left', async () => {
    let alive = true;
    const { api, calls } = fake({ reelPreviewUrl: async () => { calls.push('url'); throw none(); } });
    expect(await findPreview(api, 'r1', '555', { sleep: async () => { alive = false; }, live: () => alive })).toBeNull();
    expect(calls.filter((c) => c === 'url')).toHaveLength(1);
  });
});

// ---- M6: the phone editor layout ----

describe('editorLayoutFor', () => {
  it('phones in portrait get the pinned editor', () => {
    expect(editorLayoutFor(320, 568)).toBe('phone');
    expect(editorLayoutFor(375, 812)).toBe('phone');
    expect(editorLayoutFor(430, 932)).toBe('phone');
  });
  it('phones on their side get two panes, even when wider than a tablet', () => {
    expect(editorLayoutFor(667, 375)).toBe('landscape');
    expect(editorLayoutFor(932, 430)).toBe('landscape');
  });
  it('tablets and desktops keep the side-by-side layout', () => {
    expect(editorLayoutFor(768, 1024)).toBe('wide');
    expect(editorLayoutFor(1280, 800)).toBe('wide');
  });
});

describe('ReelPreviewPane layouts', () => {
  const photo = { assetId: 'a', variantId: 'v', name: 'One', thumbUrl: null, originalUrl: 'https://x/o.jpg', storyCrop: { x: 0, y: 0, w: 9, h: 16 } };
  const props = { photos: [photo], startsMs: [0], plan: null, beatMs: 500, crops: {}, onCrop: () => undefined, audioUrl: null, songOffsetMs: 0, volume: 1 };
  it('phone: stage and transport only, capped at 35% of the screen height; the photo strip waits for its sheet', () => {
    const html = renderToStaticMarkup(createElement(ReelPreviewPane, { ...props, layout: 'phone', side: createElement('button', null, 'Undo') }));
    expect(html).toContain('data-testid="editor-stage"');
    expect(html).toContain('h-[min(35dvh,16rem)]');
    expect(html).toContain('Undo');
    expect(html).not.toContain('Photos in the Reel');
  });
  it('phone: the photo strip opens as a modal sheet', () => {
    const html = renderToStaticMarkup(createElement(ReelPreviewPane, { ...props, layout: 'phone', photosOpen: true }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Photos in the Reel');
  });
  it('wide: the strip is inline as before', () => {
    const html = renderToStaticMarkup(createElement(ReelPreviewPane, props));
    expect(html).toContain('Photos in the Reel');
    expect(html).not.toContain('editor-stage');
  });
});
