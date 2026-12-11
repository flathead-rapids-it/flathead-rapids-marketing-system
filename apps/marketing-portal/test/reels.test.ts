import type { BeatGridData } from '../lib/api';
import {
  reelDeleteConfirmText, reelLength,
  audioErrorText, audioTimeFor, beatClipsToPhotoMs, beatsStep, centeredCrop, clampVolume, evenClips, needsResync, planRequest, planToClips, renderDone, renderText,
  secondPending, slideshowProblems, slideshowSpec, slideshowTotalMs, totalOutOfRange, trackLabel, trackLength, videoProblems, videoSpec,
} from '../lib/reels';

describe('lengths', () => {
  it('subtracts one fade per cut', () => {
    expect(slideshowTotalMs([3000, 3000, 3000], 500)).toBe(8000);
    expect(slideshowTotalMs([], 500)).toBe(0);
  });
  it('accepts a valid slideshow', () => {
    expect(slideshowProblems([3000, 3000, 3000], 500)).toEqual([]);
  });
  it('lists every refusal in plain words', () => {
    expect(slideshowProblems([3000, 3000], 500)[0]).toMatch(/at least 3 photos/);
    expect(slideshowProblems([1000, 3000, 9000], 0).join(' ')).toMatch(/Photo 1.*at least 2 s.*Photo 3.*at most 8 s/);
    expect(slideshowProblems(Array(12).fill(8000), 0).join(' ')).toMatch(/at most 90 s/);
    expect(slideshowProblems(Array(13).fill(3000), 0).join(' ')).toMatch(/at most 12 photos/);
  });
  it('flags totals outside 3 to 90 s', () => {
    expect(totalOutOfRange(2999)).toBe(true);
    expect(totalOutOfRange(3000)).toBe(false);
    expect(totalOutOfRange(90_001)).toBe(true);
  });
});

describe('beat clips to render times', () => {
  const beats = Array.from({ length: 30 }, (_, i) => i * 500);
  it('adds a fade to every photo but the last so cuts keep their beat', () => {
    const clips = evenClips(['a', 'b', 'c'], 4, 0);
    const ms = beatClipsToPhotoMs(clips, beats, 0, 500);
    expect(ms).toEqual([2500, 2500, 2000]);
    expect(slideshowTotalMs(ms, 500)).toBe(6000);
  });
  it('builds the render body', () => {
    const photos = ['a', 'b', 'c'].map((id) => ({ assetId: id, variantId: `v-${id}`, name: id, thumbUrl: null }));
    expect(slideshowSpec(photos, [2500.4, 2500, 2000], 'zoom_in', 500)).toEqual({
      kind: 'slideshow',
      spec: { photos: [{ variant_id: 'v-a', ms: 2500 }, { variant_id: 'v-b', ms: 2500 }, { variant_id: 'v-c', ms: 2000 }], motion: 'zoom_in', fade_ms: 500 },
    });
  });
});

describe('video', () => {
  it('centres a 9:16 box with whole, even pixels', () => {
    expect(centeredCrop(1920, 1080)).toEqual({ x: 657, y: 1, w: 606, h: 1077 });
    const r = centeredCrop(1920, 1080)!;
    expect(Math.abs((r.w * 16) / (r.h * 9) - 1)).toBeLessThan(0.01);
    expect(centeredCrop(1080, 1920)).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    const c = centeredCrop(1000, 1000);
    expect(c && c.w % 2).toBe(0);
    expect(c && c.x + c.w <= 1000 && c.y + c.h <= 1000).toBe(true);
  });
  it('refuses a picture too small or empty', () => {
    expect(centeredCrop(300, 300)).toBeNull();
    expect(centeredCrop(0, 100)).toBeNull();
  });
  it('checks start, end and length', () => {
    expect(videoProblems(0, 10_000, 20_000)).toEqual([]);
    expect(videoProblems(5000, 5000, null)[0]).toMatch(/after the start/);
    expect(videoProblems(0, 2000, null)[0]).toMatch(/at least 3 s/);
    expect(videoProblems(0, 91_000, null)[0]).toMatch(/at most 90 s/);
    expect(videoProblems(0, 10_000, 8000)[0]).toMatch(/after the video ends/);
  });
  it('builds the render body with whole milliseconds', () => {
    expect(videoSpec('x', 100.4, 9000.6, { x: 0, y: 0, w: 608, h: 1080 })).toEqual({
      kind: 'video',
      spec: { asset_id: 'x', start_ms: 100, end_ms: 9001, crop: { x: 0, y: 0, w: 608, h: 1080 } },
    });
  });
});

describe('plan request', () => {
  const grid = { schema: 'beat-grid/1', status: 'ready', audio_id: '1', analyzer_version: 1, analyzed_to_ms: 1000, bpm: 100, first_stable_beat_idx: 0, beats_ms: [0, 500], strength: [1, 1], downbeats: [0], sections: [], drops: [], confidence: { overall: 1, label: 'good', half_double_risk: false }, wave: { hop_ms: 20, peak_b64: 'x', low_b64: 'y' } } as BeatGridData;
  it('leaves the wave out and maps the snap', () => {
    const r = planRequest(grid, ['v1', 'v2'], 'punchy', { unit: '4', custom: 3 }, 120, 30_000);
    expect(r.grid).not.toHaveProperty('wave');
    expect(r.snap.unit).toBe('4_beats');
    expect(r.length).toEqual({ target_ms: 30_000 });
    expect(r.photos).toEqual([{ id: 'v1' }, { id: 'v2' }]);
    expect(r.audio_offset_ms).toBe(120);
    expect(planRequest(grid, [], 'calm', { unit: 'custom', custom: 3 }, 0).snap.unit).toBe('auto');
    expect(planRequest(grid, [], 'calm', { unit: 'bar', custom: 3 }, 0)).not.toHaveProperty('length');
  });
  it('turns plan clips into beat clips and drops unknown photos', () => {
    const plan = { clips: [
      { index: 0, photo_id: 'v1', start_ms: 0, end_ms: 1000, start_beat_idx: 2, length_beats: 2, on_downbeat: false },
      { index: 1, photo_id: 'zzz', start_ms: 1000, end_ms: 2000, start_beat_idx: 4, length_beats: 2, on_downbeat: true },
      { index: 2, photo_id: 'v2', start_ms: 2000, end_ms: 3000, start_beat_idx: 6, length_beats: 4, on_downbeat: true },
    ] };
    expect(planToClips(plan, ['v1', 'v2'])).toEqual([{ photoId: 'v1', startBeat: 2, lenBeats: 2 }, { photoId: 'v2', startBeat: 6, lenBeats: 4 }]);
  });
});

describe('polling and text', () => {
  it('decides what to do with a beats answer', () => {
    expect(beatsStep({ status: 'pending' }, 1000)).toBe('wait');
    expect(beatsStep({ status: 'pending' }, 90_000)).toBe('timeout');
    expect(beatsStep({ status: 'failed', error: 'x' }, 0)).toBe('failed');
    expect(beatsStep({ status: 'ready' } as BeatGridData, 99_000)).toBe('ready');
  });
  it('keeps asking quietly while the second finder runs, then stops', () => {
    const g = (status: string) => ({ status: 'ready', second_finder: { name: 'x', bpm: null, agree: null, status } }) as unknown as BeatGridData;
    expect(secondPending(g('pending'), 10_000)).toBe(true);
    expect(secondPending(g('pending'), 180_000)).toBe(false);
    expect(secondPending(g('ok'), 10_000)).toBe(false);
    expect(secondPending({ status: 'ready' } as BeatGridData, 0)).toBe(false);
  });
  it('words the render state', () => {
    expect(renderText({ status: 'processing', error: null })).toBe('Making your Reel…');
    expect(renderText({ status: 'failed', error: 'too large to convert here' })).toBe('too large to convert here');
    expect(renderText({ status: 'failed', error: null })).toBe('The Reel could not be made.');
    expect(renderText(null)).toBe('');
    expect(renderDone({ status: 'pending' })).toBe(false);
    expect(renderDone({ status: 'failed' })).toBe(true);
  });
  it('words the music errors', () => {
    expect(audioErrorText(502, 'x')).toMatch(/without music/);
    expect(audioErrorText(503, 'x')).toMatch(/not turned on/);
    expect(audioErrorText(500, 'x')).toBe('x');
  });
});

describe('audio sync', () => {
  it('moves the music by the offset and only past 40 ms', () => {
    expect(audioTimeFor(2, 300)).toBeCloseTo(2.3);
    expect(audioTimeFor(0, -500)).toBe(0);
    expect(needsResync(2.3, 2, 300)).toBe(false);
    expect(needsResync(2.35, 2, 300)).toBe(false);
    expect(needsResync(2.43, 2, 300)).toBe(true);
  });
});

describe('small helpers', () => {
  it('clamps volume to 1 to 100', () => {
    expect([clampVolume(0), clampVolume(55.4), clampVolume(500), clampVolume(NaN)]).toEqual([1, 55, 100, 50]);
  });
  it('shows track length and name', () => {
    expect(trackLength(185_000)).toBe('3:05');
    expect(trackLength(null)).toBe('');
    expect(trackLabel({ title: 'Song', artist: 'Band' })).toBe('Song · Band');
    expect(trackLabel({ title: null, artist: null })).toBe('Untitled');
  });
});

import { copyErrorText, shortId } from '../lib/reels';
import { cutOnDrop, dropTimes, fitZoom, lengthToReachDrop } from '../lib/beat-grid';

describe('render ids and copy text', () => {
  it('shortens an id and builds the copy line without links', () => {
    expect(shortId('5aa94c35-0269-4212-b94f-61e5cdf83baf')).toBe('5aa94c35');
    expect(copyErrorText({ id: 'X', status: 'failed', created_at: '2026-12-03T00:36:50.123Z', error: 'bad\nthing' })).toBe('render X | failed | 2026-12-03 00:36:50 UTC | bad thing');
  });
});

describe('drops', () => {
  const g: any = { drops: [{ t_ms: 6400, kind: 'build_start' }, { t_ms: 21400, kind: 'drop' }, { t_ms: 13900, kind: 'drop' }, { t_ms: 53300, kind: 'break' }] };
  it('lists real drops in Reel time, earliest first', () => {
    expect(dropTimes(g, 0)).toEqual([13900, 21400]);
    expect(dropTimes(g, 1000)).toEqual([12900, 20400]);
  });
  it('sets a length that keeps a tail after the drop', () => {
    expect(lengthToReachDrop(13900)).toBe(16);
    expect(lengthToReachDrop(100)).toBe(3);
    expect(lengthToReachDrop(200_000)).toBe(90);
  });
  it('finds a cut on the drop, ignoring the first clip start', () => {
    expect(cutOnDrop([{ startMs: 0 }, { startMs: 13950 }], 13900)).toBe(true);
    expect(cutOnDrop([{ startMs: 13900 }, { startMs: 5000 }], 13900)).toBe(false);
  });
  it('fits the whole song into the width', () => {
    expect(fitZoom(120_000, 600)).toBe(20);
    expect(fitZoom(10_000, 600)).toBe(60);
  });
});

describe('Reel history text', () => {
  it('shows a length as m:ss and nothing while unknown', () => {
    expect(reelLength(9000)).toBe('0:09');
    expect(reelLength(null)).toBe('');
  });
  it('the delete question names the Reel and says posted copies stay', () => {
    const t = reelDeleteConfirmText('12345678-aaaa-bbbb-cccc-dddddddddddd');
    expect(t).toContain('12345678');
    expect(t).toMatch(/stays there/);
  });
});
