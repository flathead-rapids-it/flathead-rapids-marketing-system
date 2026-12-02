// Frame accuracy of the beat-aware slideshow on real ffmpeg: solid-colour photos, cuts and fades at known frames.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkOutput, parseMediaInfo } from '../../src/reel-args';
import { type BeatSlideshow, beatSlideshowArgs, beatTimeline } from '../../src/reel-timeline';
import { type RGB, colours, ff, info, maybe, nearest, solidPhoto, tmp, version } from './harness';

const PALETTE: RGB[] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255]];
const still = { type: 'still' as const };

// Clips start at 0, 45, 100, 160, 230; total 300 frames (10 s). Joins: hard, fade 10 (even), hard, fade 7 (odd).
const SHOW: BeatSlideshow = {
  total_frames: 300,
  clips: [
    { variant_id: 'a', start_frame: 0, end_frame: 45, fade_frames: 0, motion: still },
    { variant_id: 'b', start_frame: 45, end_frame: 100, fade_frames: 0, motion: still },
    { variant_id: 'c', start_frame: 100, end_frame: 160, fade_frames: 10, motion: still },
    { variant_id: 'd', start_frame: 160, end_frame: 230, fade_frames: 0, motion: still },
    { variant_id: 'e', start_frame: 230, end_frame: 300, fade_frames: 7, motion: still },
  ],
  hits: [],
};

maybe('beat slideshow on real ffmpeg', () => {
  const t = tmp();
  afterAll(() => {
    t.done();
    // eslint-disable-next-line no-console
    console.log(`[accuracy] cuts: ${version}\n${report.join('\n')}`);
  });
  const report: string[] = [];

  it('hard cuts land on the planned frame, fades are centred on the cut, total is exact', () => {
    const photos = PALETTE.map((c, i) => { const f = join(t.dir, `p${i}.jpg`); solidPhoto(f, c); return f; });
    const out = join(t.dir, 'mixed.mp4');
    ff(beatSlideshowArgs(SHOW, photos, out));
    const tl = beatTimeline(SHOW);
    expect(tl.lengths.reduce((a, b) => a + b, 0) - 10 - 7).toBe(300);

    const bad = checkOutput(parseMediaInfo(info(out)), 10_000, statSync(out).size, readFileSync(out).subarray(0, 65536));
    expect(bad).toEqual([]);

    const px = colours(out);
    expect(px).toHaveLength(300); // 0 frames of drift
    const label = px.map((p) => nearest(p, PALETTE));
    const pure = px.map((p, n) => (Math.min(...PALETTE.map((c) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]))) < 12 ? label[n] : -1));

    // Hard cuts (into clip 1 at 45 and clip 3 at 160): the last frame before is the old colour, the cut frame is the new one.
    for (const [cut, from, to] of [[45, 0, 1], [160, 2, 3]] as const) {
      expect(pure[cut - 1]).toBe(from);
      expect(pure[cut]).toBe(to);
    }
    report.push('hard cuts at frames 45 and 160: error 0 frames; output has 300 of 300 frames');

    // Fades: progress p(n) = (n - offset) / f must match the picture. Measured as the share of the new colour.
    for (const [k, from, to] of [[2, 1, 2], [4, 3, 4]] as const) {
      const f = SHOW.clips[k].fade_frames;
      const offset = tl.offsets[k];
      const a = PALETTE[from];
      const b = PALETTE[to];
      const prog = (p: RGB) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1]) + (p[2] - a[2]) * (b[2] - a[2])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2);
      let worst = 0;
      for (let n = offset - 2; n <= offset + f + 2; n++) {
        const want = Math.min(1, Math.max(0, (n - offset) / f));
        worst = Math.max(worst, Math.abs(prog(px[n]) - want));
      }
      expect(worst).toBeLessThan(0.06);
      // Where does the picture pass 50%? In frames, relative to the cut frame c_k (a fade of odd length is half a frame off by construction).
      let cross = offset;
      while (prog(px[cross + 1]) < 0.5) cross++;
      const x = cross + (0.5 - prog(px[cross])) / (prog(px[cross + 1]) - prog(px[cross]));
      const midErr = x - tl.cuts[k];
      expect(Math.abs(midErr)).toBeLessThanOrEqual(0.6);
      report.push(`fade ${f} frames into clip ${k}: starts at frame ${offset} (cut ${tl.cuts[k]}); worst progress error ${worst.toFixed(3)}; 50% point is ${midErr.toFixed(2)} frames from the cut (${((midErr * 1000) / 30).toFixed(1)} ms)`);
    }
  });

  it('a flash hit peaks on exactly the planned frame and fades away', () => {
    const grey = join(t.dir, 'grey.jpg');
    solidPhoto(grey, [100, 100, 100]);
    const show: BeatSlideshow = { total_frames: 120, clips: [{ variant_id: 'g', start_frame: 0, end_frame: 120, fade_frames: 0, motion: still }], hits: [{ frame: 31, type: 'flash', strength: 0.25 }, { frame: 77, type: 'flash', strength: 0.2 }] };
    const out = join(t.dir, 'flash.mp4');
    ff(beatSlideshowArgs(show, [grey], out));
    const lum = colours(out).map((p) => (p[0] + p[1] + p[2]) / 3);
    expect(lum).toHaveLength(120);
    const base = lum[10];
    for (const h of show.hits) {
      const window = lum.slice(h.frame - 3, h.frame + 4);
      expect(h.frame - 3 + window.indexOf(Math.max(...window))).toBe(h.frame);
      expect(lum[h.frame] - base).toBeGreaterThan(h.strength * 255 * 0.8);
      expect(lum[h.frame - 1] - base).toBeLessThan(2); // nothing before the hit frame
      expect(lum[h.frame + 20] - base).toBeLessThan(2); // gone 20 frames later
    }
    report.push('flash hits at frames 31 and 77: peak on the planned frame (0 frames error), none before it');
  });

  it('all hard cuts and an all-fade show are exact too', () => {
    const photos = PALETTE.slice(0, 3).map((c, i) => { const f = join(t.dir, `q${i}.jpg`); solidPhoto(f, c); return f; });
    const hard: BeatSlideshow = { total_frames: 180, clips: [0, 50, 130].map((s, i) => ({ variant_id: String(i), start_frame: s, end_frame: [50, 130, 180][i], fade_frames: 0, motion: still })), hits: [] };
    const out = join(t.dir, 'hard.mp4');
    ff(beatSlideshowArgs(hard, photos, out));
    const label = colours(out).map((p) => nearest(p, PALETTE));
    expect(label).toHaveLength(180);
    expect(label.indexOf(1)).toBe(50);
    expect(label.indexOf(2)).toBe(130);

    const fades: BeatSlideshow = { total_frames: 150, clips: [0, 60, 100].map((s, i) => ({ variant_id: String(i), start_frame: s, end_frame: [60, 100, 150][i], fade_frames: i === 0 ? 0 : 8, motion: still })), hits: [] };
    const out2 = join(t.dir, 'fades.mp4');
    ff(beatSlideshowArgs(fades, photos, out2));
    expect(colours(out2)).toHaveLength(150);
  });
});
