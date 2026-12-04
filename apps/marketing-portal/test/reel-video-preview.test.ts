import { frameAt, type Plan } from '@frys/reel-plan';
import { layerSource } from '../lib/preview/draw';
import { DRIFT_MS, MIN_SEEK_GAP_MS, cropFrame, videoSync, type SyncInput } from '../lib/preview/video';
import { videoReelBody } from '../lib/reels';

const crop = { x: 656, y: 0, w: 608, h: 1080 };

describe('cropFrame: the 9:16 box of the source video on the stage', () => {
  const plain = { layers: [{ photo_id: 'video', zoom: 1, originX: 0, originY: 0, alpha: 1 }], flash: 0, source_ms: 1234, speed: 0.5 };

  it('draws exactly the crop box (no pulse), and keeps the source time and speed', () => {
    const f = cropFrame(plain, crop, 1920, 1080);
    const b = layerSource(f.layers[0], 1920, 1080, 1080, 1920);
    expect(b.sx).toBeCloseTo(crop.x, 3);
    expect(b.sy).toBeCloseTo(crop.y, 3);
    expect(b.sw).toBeCloseTo(crop.w, 3);
    expect(Math.abs(b.sh - crop.h)).toBeLessThan(2); // a 9:16 box is rounded to whole pixels
    expect(f.source_ms).toBe(1234);
    expect(f.speed).toBe(0.5);
  });

  it('a zoom pulse shrinks the box about its own centre', () => {
    const f = cropFrame({ ...plain, layers: [{ ...plain.layers[0], zoom: 1.04 }] }, crop, 1920, 1080);
    const b = layerSource(f.layers[0], 1920, 1080, 1080, 1920);
    expect(b.sx + b.sw / 2).toBeCloseTo(crop.x + crop.w / 2, 3);
    expect(b.sw).toBeCloseTo(crop.w / 1.04, 3);
  });

  it('a crop that is not centred is honoured', () => {
    const f = cropFrame(plain, { x: 0, y: 0, w: 608, h: 1080 }, 1920, 1080);
    expect(layerSource(f.layers[0], 1920, 1080, 1080, 1920).sx).toBeCloseTo(0, 3);
  });
});

describe('videoSync: the hidden video follows the plan', () => {
  const base: SyncInput = { nowMs: 5000, targetMs: 5000, speed: 1, playing: true, seeking: false, lastSeekAt: null, at: 10_000 };

  it('plays at the speed of the plan and does not seek while it is on time', () => {
    const o = videoSync({ ...base, speed: 0.5, nowMs: 5000 + DRIFT_MS - 10 });
    expect(o).toEqual({ seekToMs: null, rate: 0.5, play: true });
  });

  it('seeks ahead when it drifts, but never during a seek or twice within the gap', () => {
    const drift = { ...base, nowMs: 4000 };
    expect(videoSync(drift).seekToMs).toBeGreaterThan(5000);
    expect(videoSync({ ...drift, seeking: true }).seekToMs).toBeNull();
    expect(videoSync({ ...drift, lastSeekAt: drift.at - (MIN_SEEK_GAP_MS - 50) }).seekToMs).toBeNull();
    expect(videoSync({ ...drift, lastSeekAt: drift.at - MIN_SEEK_GAP_MS }).seekToMs).not.toBeNull();
  });

  it('paused: sits on the exact time, one seek at a time', () => {
    const p = { ...base, playing: false, nowMs: 4000 };
    expect(videoSync(p)).toEqual({ seekToMs: 5000, rate: 1, play: false });
    expect(videoSync({ ...p, seeking: true }).seekToMs).toBeNull();
    expect(videoSync({ ...p, nowMs: 5010 }).seekToMs).toBeNull();
  });

  it('keeps the rate inside what browsers accept', () => {
    expect(videoSync({ ...base, speed: 0.1 }).rate).toBe(0.25);
    expect(videoSync({ ...base, speed: 9 }).rate).toBe(4);
  });
});

describe('the preview follows the speed ramps of a plan', () => {
  const plan = {
    schema: 'reel-plan/1', engine_version: 't', plan_id: 't', kind: 'video', fps: 30, total_ms: 5000, total_frames: 150, audio: { audio_id: null, offset_ms: 0 },
    clips: [], hits: [], source: { src_start_ms: 0, src_end_ms: 6000, source_used_ms: 4500, min_speed: 0.5 },
    speed_ramps: [{ id: 'r', start_ms: 1000, end_ms: 2000, start_frame: 30, end_frame: 60, speed_from: 0.5, speed_to: 0.5, easing: 'linear' }],
    stats: {}, warnings: [], errors: [],
  } as unknown as Plan;

  it('a slow ramp moves the video half as fast as the Reel', () => {
    const a = cropFrame(frameAt(plan, 40), crop, 1920, 1080);
    const b = cropFrame(frameAt(plan, 41), crop, 1920, 1080);
    expect(a.speed).toBeCloseTo(0.5, 5);
    expect((b.source_ms as number) - (a.source_ms as number)).toBeCloseTo(1000 / 30 / 2, 1);
  });
});

describe('videoReelBody: a speed plan reaches the render request', () => {
  const beat = { request: { kind: 'video' }, plan: { speed_ramps: [{ id: 'r1' }] } };
  const c = { x: 0, y: 0, w: 608, h: 1080 };

  it('with a plan the body carries the whole plan, ramps included', () => {
    const body = videoReelBody('a1', c, { startMs: 0, endMs: 10_000 }, beat);
    expect(body).toEqual({ kind: 'video', spec: { asset_id: 'a1', crop: c }, beat });
  });
  it('without a plan it is the plain trim', () => {
    const body = videoReelBody('a1', c, { startMs: 1000, endMs: 11_000 }, null);
    expect(body).toEqual({ kind: 'video', spec: { asset_id: 'a1', start_ms: 1000, end_ms: 11_000, crop: c } });
  });
});
