import { plan } from '../src/plan';
import { PACING, cutBeats, holdMsFor, photoCountFor, sizingLengthMs, styleForTempo, MAX_REEL_PHOTOS } from '../src/pacing';
import { STYLES } from '../src/styles';
import { makeGrid, slideshow } from './helpers';

const holds = (style: 'calm' | 'punchy' | 'hype', bpm: number, over = {}) => {
  const p = plan(slideshow(style, over, makeGrid({ bpm })));
  return { p, ms: p.clips.map((c: any) => c.end_ms - c.start_ms) as number[] };
};
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

describe('pacing table', () => {
  it('is the one source of the planner minimum holds', () => {
    for (const s of ['calm', 'punchy', 'hype'] as const) expect(STYLES[s].minHoldMs).toBe(PACING[s].minHoldMs);
  });
  it('cut length in beats: hype every beat, joyful 2, calm 4 (8 on a fast song)', () => {
    expect(cutBeats('hype', 128)).toBe(1);
    expect(cutBeats('punchy', 128)).toBe(2);
    expect(cutBeats('calm', 100)).toBe(4);
    expect(cutBeats('calm', 128)).toBe(8);
    expect(cutBeats('calm', 64)).toBe(8); // 64 folds up to 128
  });
  it('hold: hype about half a second to a second, calm 2 s and up', () => {
    expect(holdMsFor('hype', 128)).toBeGreaterThanOrEqual(450);
    expect(holdMsFor('hype', 128)).toBeLessThanOrEqual(1000);
    expect(holdMsFor('hype', 160)).toBeLessThanOrEqual(1000);
    expect(holdMsFor('punchy', 128)).toBeLessThanOrEqual(1500);
    expect(holdMsFor('calm', 100)).toBeGreaterThanOrEqual(2000);
    expect(holdMsFor('calm', 128)).toBeGreaterThanOrEqual(2000);
  });
  it('a grid at double or half time gives the same hold', () => {
    expect(holdMsFor('hype', 64)).toBeCloseTo(holdMsFor('hype', 128), 5);
    expect(holdMsFor('hype', 256)).toBeCloseTo(holdMsFor('hype', 128), 5);
  });
  it('tempo alone picks a pace', () => {
    expect(styleForTempo(150)).toBe('hype');
    expect(styleForTempo(120)).toBe('punchy');
    expect(styleForTempo(90)).toBe('calm');
  });
});

describe('planner follows the mood table', () => {
  it('hype at 128 BPM: holds of 0.45 to 1.5 s, every cut on a beat', () => {
    const { p, ms } = holds('hype', 128, { length: { target_ms: 20_000 } });
    expect(median(ms)).toBeGreaterThanOrEqual(450);
    expect(median(ms)).toBeLessThanOrEqual(1500);
    expect(Math.max(...p.clips.map((c: any) => c.length_beats))).toBeLessThanOrEqual(4);
    for (const c of p.clips) expect(Number.isInteger(c.start_beat_idx)).toBe(true);
    expect(p.clips.length).toBeGreaterThan(12);
  });
  it('calm at 128 BPM: median hold of 2 to 8 s', () => {
    const { ms } = holds('calm', 128);
    expect(median(ms)).toBeGreaterThanOrEqual(2000);
    expect(median(ms)).toBeLessThanOrEqual(8000);
  });
  it('hype never shows the same photo twice in a row when it repeats photos', () => {
    const { p } = holds('hype', 128, { length: { target_ms: 20_000 } });
    for (let i = 1; i < p.clips.length; i++) expect(p.clips[i].photo_id).not.toBe(p.clips[i - 1].photo_id);
  });
});

describe('photo count follows the mood and the length', () => {
  it('calm needs fewer photos than hype for the same song', () => {
    const calm = photoCountFor('calm', 100, 20_000);
    const joy = photoCountFor('punchy', 100, 20_000);
    expect(calm.count).toBe(Math.round(20_000 / calm.holdMs));
    expect(calm.count).toBeLessThan(joy.count);
    expect(calm.repeats).toBe(false);
  });
  it('a longer song needs more photos, up to the render limit', () => {
    expect(photoCountFor('calm', 100, 30_000).count).toBeGreaterThan(photoCountFor('calm', 100, 12_000).count);
    const hype = photoCountFor('hype', 128, 60_000);
    expect(hype.count).toBe(MAX_REEL_PHOTOS);
    expect(hype.repeats).toBe(true);
  });
  it('is capped by the good photos that exist, and never below 3', () => {
    expect(photoCountFor('hype', 128, 30_000, 7).count).toBe(7);
    expect(photoCountFor('hype', 128, 30_000, 2).count).toBe(MAX_REEL_PHOTOS); // fewer than 3: the cap does not apply, the Reel needs 3
    expect(photoCountFor('calm', 100, 4_000).count).toBe(3);
  });
  it('sizes for the track length, at most 30 s', () => {
    expect(sizingLengthMs(20_000)).toBe(20_000);
    expect(sizingLengthMs(200_000)).toBe(30_000);
    expect(sizingLengthMs(null)).toBe(30_000);
  });
});
