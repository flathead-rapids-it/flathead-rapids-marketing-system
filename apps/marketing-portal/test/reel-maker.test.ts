import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MusicRow } from '../components/MusicRow';
import { frameAt, type Plan } from '@frys/reel-plan';
import { assetIdFromKey, parseReopen } from '../lib/reel-reopen';
import { cropsToSend, fixedPlan, reelMeta, slideshowSpec, type Photo } from '../lib/reels';
import { photoKey } from '../components/useStagePhotos';

const story = { x: 0, y: 0, w: 1080, h: 1920 };
const ph = (id: string, storyCrop: Photo['storyCrop'] = story): Photo => ({ assetId: `a-${id}`, variantId: id, name: id, thumbUrl: null, originalUrl: `https://x/${id}.jpg`, storyCrop });

describe('crops to send', () => {
  it('sends only crops that differ from the Story crop, whole pixels, only for photos in the Reel', () => {
    const photos = [ph('v1'), ph('v2'), ph('v3')];
    const out = cropsToSend(photos, { v1: { ...story }, v2: { x: 10.4, y: 0, w: 540, h: 960 }, gone: { x: 1, y: 1, w: 1, h: 1 } });
    expect(out).toEqual({ v2: { x: 10, y: 0, w: 540, h: 960 } });
  });
  it('a photo without a known Story crop sends its custom crop', () => {
    expect(cropsToSend([ph('v1', null)], { v1: story })).toEqual({ v1: story });
  });
  it('a plain spec carries crops in spec.crops, and none when there are none', () => {
    const photos = [ph('v1'), ph('v2'), ph('v3')];
    const withCrop = slideshowSpec(photos, [3000, 3000, 3000], 'still', 0, { v2: { x: 5, y: 0, w: 540, h: 960 } });
    expect(withCrop.kind === 'slideshow' && withCrop.spec.crops).toEqual({ v2: { x: 5, y: 0, w: 540, h: 960 } });
    const none = slideshowSpec(photos, [3000, 3000, 3000], 'still', 0, {});
    expect(none.kind === 'slideshow' && 'crops' in none.spec).toBe(false);
  });
});

describe('reelMeta', () => {
  it('trims the title, leaves it out when empty, and names the song', () => {
    expect(reelMeta('  Summer  ', { audio_id: 'au1', title: 'Song', artist: 'Band' })).toEqual({ title: 'Summer', audio: { id: 'au1', title: 'Song', artist: 'Band' } });
    expect(reelMeta('   ', null)).toEqual({});
  });
});

describe('fixedPlan for the preview', () => {
  const photos = [ph('v1'), ph('v2'), ph('v3')];
  const plan = fixedPlan(photos, [3000, 3000, 3000], 500, 'zoom_in');
  it('is as long as the render says: sum of times minus one fade per cut', () => {
    expect(plan.total_frames).toBe(Math.round((8000 * 30) / 1000));
  });
  it('every photo is on screen for its own time, as in the render (fade overlaps included)', () => {
    const p = plan as unknown as Plan;
    for (const id of ['v1', 'v2', 'v3']) {
      let n = 0;
      for (let f = 0; f < plan.total_frames; f++) if (frameAt(p, f).layers.some((l) => l.photo_id === id)) n++;
      expect(n).toBe(90); // 3000 ms at 30 fps, the render's clip length
    }
  });
  it('drives frameAt: the first photo at the start, the last at the end, a blend during a fade', () => {
    const p = plan as unknown as Plan;
    expect(frameAt(p, 0).layers.map((l) => l.photo_id)).toEqual(['v1']);
    expect(frameAt(p, plan.total_frames - 1).layers.at(-1)?.photo_id).toBe('v3');
    const cut = plan.clips[1].start_frame;
    const mid = frameAt(p, cut);
    expect(mid.layers.map((l) => l.photo_id)).toEqual(['v1', 'v2']);
    expect(mid.layers[1].alpha).toBeGreaterThan(0);
  });
});

describe('re-open a Reel', () => {
  it('reads a plain spec: photos, times, motion, fade, and only crops of its photos', () => {
    const r = parseReopen({ kind: 'slideshow', spec: { photos: [{ variant_id: 'v1', ms: 3000 }, { variant_id: 'v2', ms: 4000 }], motion: 'pan', fade_ms: 400, crops: { v2: { x: 1, y: 2, w: 3, h: 4 }, other: { x: 1, y: 2, w: 3, h: 4 } } } });
    expect(r).toMatchObject({ variantIds: ['v1', 'v2'], photoMs: [3000, 4000], motion: 'pan', fadeMs: 400, clips: null, audioId: null, crops: { v2: { x: 1, y: 2, w: 3, h: 4 } } });
  });
  it('reads a beat plan: cuts as clips, song id, fade and zoom-out', () => {
    const plan = {
      audio: { audio_id: 'au1', offset_ms: 0 },
      clips: [
        { photo_id: 'v1', start_beat_idx: 4, length_beats: 4, motion: { type: 'zoom_in', from: 1.08, to: 1 }, transition_in: { type: 'cut', ms: 0 } },
        { photo_id: 'v2', start_beat_idx: 8, length_beats: 2, motion: { type: 'still' }, transition_in: { type: 'fade', ms: 200 } },
      ],
    };
    const r = parseReopen({ kind: 'slideshow', spec: { photos: [], beat: { plan } } });
    expect(r).toMatchObject({ variantIds: ['v1', 'v2'], audioId: 'au1', motion: 'zoom_out', fadeMs: 200, photoMs: null });
    expect(r?.clips).toEqual([{ photoId: 'v1', startBeat: 4, lenBeats: 4 }, { photoId: 'v2', startBeat: 8, lenBeats: 2 }]);
  });
  it('refuses a video Reel and a spec it cannot read', () => {
    expect(parseReopen({ kind: 'video', spec: { asset_id: 'x' } })).toBeNull();
    expect(parseReopen({ kind: 'slideshow', spec: { photos: [{ ms: 1 }] } })).toBeNull();
    expect(parseReopen({ kind: 'slideshow', spec: null })).toBeNull();
  });
  it('takes the asset id from a variant storage key', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    expect(assetIdFromKey(`variants/${id}/story.jpg`)).toBe(id);
    expect(assetIdFromKey('variants/nope/story.jpg')).toBeNull();
    expect(assetIdFromKey(undefined)).toBeNull();
  });
});

describe('what the stage decodes', () => {
  it('uses the custom crop, else the Story crop, and decodes again when the crop changes', () => {
    const p = ph('v1');
    const a = photoKey(p, {});
    const b = photoKey(p, { v1: { x: 5, y: 5, w: 540, h: 960 } });
    expect(a.crop).toEqual(story);
    expect(b.crop).toEqual({ x: 5, y: 5, w: 540, h: 960 });
    expect(a.key).not.toBe(b.key);
  });
  it('without the full photo it shows the small picture as it is', () => {
    const p: Photo = { ...ph('v1'), originalUrl: null, thumbUrl: 'https://x/t.jpg' };
    expect(photoKey(p, { v1: story })).toMatchObject({ url: 'https://x/t.jpg', crop: null });
  });
});

describe('music row on a narrow phone', () => {
  const track = { audio_id: 'au1', title: 'A very long song title '.repeat(8), artist: 'Band', duration_ms: 200000, preview_url: 'https://x/a.mp3', cover_url: null } as never;
  const html = renderToStaticMarkup(createElement(MusicRow, { t: track, on: false, picked: true, onToggle: () => {}, onPick: () => {} }));
  it('lets the row wrap and the title shrink, so nothing widens the page', () => {
    expect(html).toContain('flex-wrap');
    expect(html).toContain('min-w-0');
    expect(html).toContain('break-words');
    expect(html).not.toContain('truncate font-medium');
  });
  it('keeps 44 px Play and Use buttons', () => {
    expect(html).toContain('size-11');
    expect(html).toContain('min-h-11');
    expect(html).toContain('Picked ✓');
  });
});
