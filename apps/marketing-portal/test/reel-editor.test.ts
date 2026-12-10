import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReelCropEditor from '../components/ReelCropEditor';
import { readFileSync } from 'fs';
import { join } from 'path';
import { OFF_BEAT_NOTE, defaultFadeMs, medianBeatMs, resyncTarget } from '../lib/reels';
import { dragBeat, pinchFactor, sliderToZoom, tickLabel, tickStepMs, ticksIn, zoomAround, zoomToSlider, FRAME_MS } from '../lib/beat-grid';

const base = { audioSec: 2.3, videoSec: 2, offsetMs: 300, busy: false, lastSeekAt: 0, now: 10_000 };

describe('resyncTarget', () => {
  it('leaves a small drift alone', () => expect(resyncTarget({ ...base, audioSec: 2.4 })).toBeNull());
  it('moves the song past 120 ms', () => expect(resyncTarget({ ...base, audioSec: 2.5 })).toBeCloseTo(2.3));
  it('does not seek while seeking or without data', () => expect(resyncTarget({ ...base, audioSec: 5, busy: true })).toBeNull());
  it('waits 500 ms after a seek', () => {
    expect(resyncTarget({ ...base, audioSec: 5, lastSeekAt: 9_700 })).toBeNull();
    expect(resyncTarget({ ...base, audioSec: 5, lastSeekAt: 9_400 })).toBeCloseTo(2.3);
  });
});

describe('no sync wording in the Reel players', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  it.each(['components/ReelDetail.tsx', 'components/beat/Transport.tsx', 'components/objective/ReelSection.tsx'])('%s shows no sync readout', (f) => {
    const src = read(f);
    expect(src).not.toMatch(/DriftBadge|driftText|driftLevel|Sync (good|close|off)|Song sync/);
  });
  it('the notice has no jargon', () => expect(OFF_BEAT_NOTE).not.toMatch(/sync|drift|\bms\b/i));
});

describe('default fade', () => {
  it('is half a beat when a beat is short', () => {
    expect(defaultFadeMs(413)).toBe(207);
    expect(defaultFadeMs(2000)).toBe(500);
    expect(defaultFadeMs(null)).toBe(500);
  });
  it('median beat gap', () => {
    expect(medianBeatMs([0, 400, 800, 1250])).toBe(400);
    expect(medianBeatMs([5])).toBeNull();
  });
});

describe('zoom', () => {
  it('keeps the time under the anchor still', () => {
    const r = zoomAround(100, 200, 300, 100); // 4 s under the anchor
    expect(r.pxPerSec).toBe(200);
    expect((r.scrollLeft + 100) / 200).toBeCloseTo(4);
  });
  it('clamps and never scrolls below 0', () => {
    expect(zoomAround(100, 1e9, 0, 0).pxPerSec).toBe(3000);
    expect(zoomAround(100, 20, 0, 500).scrollLeft).toBe(0);
  });
  it('slider round trip', () => expect(sliderToZoom(zoomToSlider(250))).toBeCloseTo(250, 0));
  it('pinch factor', () => {
    expect(pinchFactor(100, 200)).toBe(2);
    expect(pinchFactor(0, 200)).toBe(1);
  });
});

describe('ruler ticks', () => {
  it('goes down to one frame when zoomed all the way in', () => {
    expect(tickStepMs(3000)).toBeCloseTo(FRAME_MS);
    expect(tickStepMs(20)).toBe(5000);
  });
  it('lists ticks in range and caps them', () => {
    expect(ticksIn(900, 3100, 1000)).toEqual([1000, 2000, 3000]);
    expect(ticksIn(0, 1e9, 1, 400)).toHaveLength(400);
  });
  it('labels by step', () => {
    expect(tickLabel(65_000, 5000)).toBe('1:05');
    expect(tickLabel(1500, 500)).toBe('1.5s');
    expect(tickLabel(1033.33, FRAME_MS)).toBe('1.03s');
  });
});

describe('dragBeat', () => {
  const beats = [0, 500, 1000, 1500, 2000];
  it('picks the nearest allowed beat inside the range', () => {
    // 80 px/s: 120 px = 1500 ms; offset 0
    expect(dragBeat(120, 80, 0, beats, [1, 2, 3, 4], [1, 4])).toBe(3);
    expect(dragBeat(120, 80, 0, beats, [2, 4], [1, 4])).toBe(2);
    expect(dragBeat(1000, 80, 0, beats, [1, 2, 3, 4], [1, 2])).toBe(2);
  });
  it('adds the offset', () => expect(dragBeat(0, 80, 500, beats, [1, 2], [1, 2])).toBe(1));
});

describe('crop editor on a phone', () => {
  const r = { x: 0, y: 0, w: 540, h: 960 };
  const html = renderToStaticMarkup(createElement(ReelCropEditor, { imageUrl: 'https://x/p.jpg', crop: r, storyCrop: r, onDone: () => {}, onCancel: () => {} }));
  it('fills the screen above the tab bar (z-50) with Done and Cancel in a sticky top bar', () => {
    expect(html).toContain('fixed inset-0 z-[60]');
    expect(html.indexOf('Cancel')).toBeLessThan(html.indexOf('Zoom'));
    expect(html.indexOf('>Done<')).toBeLessThan(html.indexOf('Zoom'));
    expect(html).toContain('sticky top-0');
  });
  it('has a button for every move and zoom, 44 px each, and keeps the bottom safe area', () => {
    for (const label of ['Move crop left', 'Move crop right', 'Move crop up', 'Move crop down', 'Zoom in', 'Zoom out']) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('size-11');
    expect(html).toContain('safe-area-inset-bottom');
  });
});
