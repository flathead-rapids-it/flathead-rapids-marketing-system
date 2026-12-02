// Zoompan jitter at different prescales. zoompan rounds its crop window to whole pixels of the PRESCALED photo, so a bigger prescale
// gives smaller steps. We render a photo with one small bright dot, find the dot in every output frame (centroid, so sub-pixel),
// and compare its path with the exact path. Two numbers per run (in output pixels):
//   error  = |found - exact|                                  (where the dot is)
//   jerk   = |second difference of found - of exact|          (how much it shudders from frame to frame)
import { join } from 'node:path';
import { type BeatSlideshow, beatSlideshowArgs, beatTimeline } from '../../src/reel-timeline';
import { ff, greyFrames, maybe, pct, tmp, version } from './harness';

const W = 1080;
const H = 1920;
const DOT = { x: 760, y: 640 }; // in the photo, in output pixels
const R = 14;

function dotPhoto(file: string): void {
  ff(['-f', 'lavfi', '-i', `nullsrc=s=${W}x${H},format=yuv420p,geq=lum='16+219*clip(${R}-hypot(X-${DOT.x},Y-${DOT.y})+0.5,0,1)':cb=128:cr=128`, '-frames:v', '1', file.replace(/\.jpg$/, '.png')]);
}

function centroid(g: Buffer): { x: number; y: number } {
  let sw = 0, sx = 0, sy = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const v = g[row + x] - 24;
      if (v > 8) { sw += v; sx += v * x; sy += v * y; }
    }
  }
  return { x: sx / sw, y: sy / sw };
}

const d2 = (a: number[]) => a.slice(2).map((_, i) => a[i + 2] - 2 * a[i + 1] + a[i]);

interface Row { prescale: number; motion: string; errMax: number; jerkP95: number; jerkMax: number; secs: number }

maybe('zoompan jitter by prescale', () => {
  const t = tmp();
  const rows: Row[] = [];
  afterAll(() => {
    t.done();
    // eslint-disable-next-line no-console
    console.log(`[accuracy] jitter: ${version}\nprescale motion errMax(px) jerkP95(px) jerkMax(px) render(s)\n${rows.map((r) => `${r.prescale} ${r.motion} ${r.errMax.toFixed(2)} ${r.jerkP95.toFixed(3)} ${r.jerkMax.toFixed(3)} ${r.secs.toFixed(1)}`).join('\n')}`);
  });

  const cases = [
    { name: 'zoom 1.00 to 1.08 over 4 s', frames: 120, from: 1, to: 1.08, anchor: { x: 0.5, y: 0.5 } },
    { name: 'slow zoom 1.00 to 1.03 over 8 s', frames: 240, from: 1, to: 1.03, anchor: { x: 0.7, y: 0.35 } },
  ];

  // The full table (prescale 1, 2, 4 and both motions, about 65 s on a Mac) runs with REEL_JITTER_FULL=1. By default: the 4 s zoom at 2x and 4x.
  const full = process.env.REEL_JITTER_FULL === '1';
  for (const prescale of full ? [1, 2, 4] : [2, 4]) {
    for (const c of full ? cases : cases.slice(0, 1)) {
      it(`prescale ${prescale}, ${c.name}`, () => {
        const photo = join(t.dir, 'dot.png');
        dotPhoto(photo);
        // A clip needs 3 clips for the plan rules elsewhere, but the render takes one: a single clip is a valid slideshow here.
        const show: BeatSlideshow = { total_frames: c.frames, clips: [{ variant_id: 'a', start_frame: 0, end_frame: c.frames, fade_frames: 0, motion: { type: 'zoom_in', from: c.from, to: c.to, anchor: c.anchor } }], hits: [] };
        const out = join(t.dir, `j-${prescale}-${c.frames}.mp4`);
        const t0 = Date.now();
        ff(beatSlideshowArgs(show, [photo], out, { prescale }));
        const secs = (Date.now() - t0) / 1000;
        const frames = greyFrames(out).slice(0, c.frames);
        expect(frames).toHaveLength(c.frames);
        const found = frames.map(centroid);
        const last = beatTimeline(show).lengths[0] - 1;
        // Exact path: zoom z(n), window origin = anchor * (1 - 1/z), dot position = (dot - origin * size) * z.
        const exact = found.map((_, n) => {
          const z = c.from + ((c.to - c.from) * n) / last;
          return { x: (DOT.x - c.anchor.x * W * (1 - 1 / z)) * z, y: (DOT.y - c.anchor.y * H * (1 - 1 / z)) * z };
        });
        const err = found.map((f, n) => Math.hypot(f.x - exact[n].x, f.y - exact[n].y));
        const jx = d2(found.map((f) => f.x)).map((v, i) => v - d2(exact.map((e) => e.x))[i]);
        const jy = d2(found.map((f) => f.y)).map((v, i) => v - d2(exact.map((e) => e.y))[i]);
        const jerk = jx.map((v, i) => Math.hypot(v, jy[i]));
        rows.push({ prescale, motion: c.name, errMax: Math.max(...err), jerkP95: pct(jerk, 0.95), jerkMax: Math.max(...jerk), secs });
        if (prescale >= 2) expect(Math.max(...jerk)).toBeLessThan(1.5); // under 1.5 px of shudder at 2x or more
      });
    }
  }
});
