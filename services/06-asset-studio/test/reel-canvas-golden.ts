// Fixed inputs for the 9:16 regression test. The expected hashes in reel-canvas.test.ts were taken from the code BEFORE the Canvas change.
import { createHash } from 'node:crypto';
import { slideshowArgs, slideshowGraph, slideshowTimeline, videoArgs, checkOutput, type SlideshowSpec, type VideoSpec } from '../src/reel-args.js';
import { beatSlideshowArgs } from '../src/reel-timeline.js';
import { rampVideoArgs } from '../src/reel-ramp.js';
import { slideshowFromPlan } from '../src/reel-timeline.js';
import type { PreparedOverlay } from '../src/reel-overlays.js';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
export const SLIDE: SlideshowSpec = {
  photos: [{ variant_id: id(1), ms: 3000 }, { variant_id: id(2), ms: 3000 }, { variant_id: id(3), ms: 2500 }],
  motion: 'zoom_in',
  fade_ms: 500,
  frames: { [id(2)]: { from: { cx: 0.4, cy: 0.5, zoom: 1 }, to: { cx: 0.6, cy: 0.4, zoom: 1.5 }, ease: 'in_out' } },
  look: undefined,
};
export const OV: PreparedOverlay[] = [
  { file: '/tmp/o0.png', x: 100, y: 200, start_ms: 500, end_ms: 4000, fade_ms: 300 },
  { file: '/tmp/o1.png', x: 300, y: 900, start_ms: 1000, end_ms: 5000, fade_ms: 0, pop: { w: 200, h: 100, motion: 'pop-in' } },
];
export const VIDEO: VideoSpec = { asset_id: id(9), start_ms: 1000, end_ms: 6000, crop: { x: 0, y: 0, w: 540, h: 960 } };

export function goldenParts(): Record<string, unknown> {
  const files = [id(1), id(2), id(3)].map((v) => `/tmp/${v}.jpg`);
  const tl = slideshowTimeline(SLIDE.photos.map((p) => p.ms), SLIDE.fade_ms);
  const plan = slideshowFromPlan as unknown;
  void plan;
  return {
    slide: slideshowArgs(SLIDE, files, '/tmp/out.mp4'),
    slideOv: slideshowArgs(SLIDE, files, '/tmp/out.mp4', OV),
    slideCut: slideshowArgs({ ...SLIDE, fade_ms: 0 }, files, '/tmp/out.mp4', OV),
    graph: slideshowGraph(SLIDE, tl),
    video: videoArgs(VIDEO, true, '/tmp/in.mp4', '/tmp/out.mp4'),
    videoOv: videoArgs(VIDEO, false, '/tmp/in.mp4', '/tmp/out.mp4', OV),
    check: checkOutput({ width: 1080, height: 1920, durationMs: 1000, fps: 30, video: 'h264', pixFmt: 'yuv420p', audio: 'aac', sampleRate: 48000 }, 1000, 10, Buffer.alloc(0)),
    beat: beatSlideshowArgs(
      { clips: [
        { variant_id: id(1), start_frame: 0, end_frame: 60, motion: { type: 'zoom_in', from: 1, to: 1.1, anchor: { x: 0.5, y: 0.4 } }, fade_frames: 0 },
        { variant_id: id(2), start_frame: 60, end_frame: 120, motion: { type: 'still' }, fade_frames: 10 },
      ], hits: [{ frame: 30, type: 'flash', strength: 0.2 }], total_frames: 120 } as any,
      ['/tmp/a.jpg', '/tmp/b.jpg'], '/tmp/out.mp4', { beatFrames: 15, overlays: OV }
    ),
    ramp: rampVideoArgs({ ramps: [], total_frames: 90, src_start_ms: 0, crop: { x: 0, y: 0, w: 540, h: 960 }, hits: [] } as any, '/tmp/in.mp4', '/tmp/out.mp4', { overlays: OV }),
  };
}

export const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
