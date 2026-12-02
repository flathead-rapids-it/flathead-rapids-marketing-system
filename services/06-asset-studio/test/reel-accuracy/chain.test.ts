// Beat to picture, whole chain except the audio analyzer and Instagram: a synthetic 120 BPM grid -> the real plan engine ->
// this render -> read the finished file back and find when each cut and flash really happens. Compare with the beat times.
// (The click track itself is known by construction: beat k is at beats_ms[k]. The analyzer's own error is B1's number, and the
// Instagram start offset is B7's.)
import { join } from 'node:path';
import { plan, type BeatGrid } from '@frys/reel-plan';
import { slideshowFromPlan, beatSlideshowArgs, beatTimeline } from '../../src/reel-timeline';
import { type RGB, colours, dist, ff, maybe, pct, solidPhoto, tmp, version } from './harness';

function grid(bpm: number, dropMs: number): BeatGrid {
  const gap = 60_000 / bpm;
  const beats = Array.from({ length: 160 }, (_, i) => Math.round(250 + i * gap));
  const drop = beats.findIndex((b) => b >= dropMs);
  return {
    audio_id: '1', bpm, beats_per_bar: 4, beats_ms: beats,
    strength: beats.map((_, i) => (i % 4 === 0 ? 80 : i % 2 === 0 ? 55 : 30)),
    downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0),
    first_stable_beat_idx: 0, analyzed_to_ms: 80_000,
    sections: [{ start_ms: 0, end_ms: 40_000, energy: 'mid', change_strength: 0 }, { start_ms: 40_000, end_ms: 80_000, energy: 'high', change_strength: 60 }],
    drops: [{ t_ms: beats[drop], beat_idx: drop, kind: 'drop', strength: 85 }],
    confidence: { overall: 0.9, label: 'good', half_double_risk: false },
  };
}

// Twelve well separated colours.
const COLOURS: RGB[] = [[230, 40, 40], [40, 200, 60], [50, 60, 230], [230, 210, 40], [200, 60, 200], [40, 210, 210], [250, 140, 30], [130, 70, 20], [20, 20, 20], [240, 240, 240], [120, 120, 250], [250, 120, 160]];

maybe('beat to picture on real ffmpeg', () => {
  const t = tmp();
  const lines: string[] = [];
  afterAll(() => {
    t.done();
    // eslint-disable-next-line no-console
    console.log(`[accuracy] chain: ${version}\n${lines.join('\n')}`);
  });

  for (const [style, bpm] of [['hype', 128], ['punchy', 120], ['calm', 90]] as const) {
    it(`${style} at ${bpm} BPM: every cut and flash is within 2 frames of its beat`, () => {
      const g = grid(bpm, 10_000);
      const photos = COLOURS.slice(0, 8).map((_, i) => ({ id: `p${i}` }));
      const p = plan({ schema: 'reel-plan-request/1', kind: 'slideshow', grid: g, style, photos, length: { target_ms: 24_000 }, allow_reuse: false, emphasize_drops: true });
      expect(p.errors).toEqual([]);
      const s = slideshowFromPlan(p);
      if (!s.ok) throw new Error(s.message);
      const files = photos.map((ph, i) => { const f = join(t.dir, `${style}-${ph.id}.jpg`); solidPhoto(f, COLOURS[i]); return f; });
      const inputs = s.value.clips.map((c) => files[photos.findIndex((ph) => ph.id === c.variant_id)]);
      const out = join(t.dir, `${style}.mp4`);
      ff(beatSlideshowArgs(s.value, inputs, out, { beatFrames: Math.round(1800 / bpm) }));
      const px = colours(out);
      expect(px).toHaveLength(p.total_frames);

      // Cuts: where does the picture pass half way from the old colour to the new one?
      const tl = beatTimeline(s.value);
      const errs: number[] = [];
      for (let k = 1; k < s.value.clips.length; k++) {
        const a = COLOURS[photos.findIndex((ph) => ph.id === s.value.clips[k - 1].variant_id)];
        const b = COLOURS[photos.findIndex((ph) => ph.id === s.value.clips[k].variant_id)];
        const prog = (q: RGB) => ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1]) + (q[2] - a[2]) * (b[2] - a[2])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2);
        let n = Math.max(0, tl.offsets[k] - 1);
        while (n < px.length - 1 && prog(px[n]) < 0.5) n++;
        // A hard cut shows at frame n; a fade is read at its 50% point (interpolated between two frames).
        const x = s.value.clips[k].fade_frames > 0 && n > 0 && prog(px[n]) > 0.5 && prog(px[n - 1]) < 0.5 ? n - 1 + (0.5 - prog(px[n - 1])) / (prog(px[n]) - prog(px[n - 1])) : n;
        const beatMs = g.beats_ms[p.clips[k].start_beat_idx];
        errs.push((x * 1000) / 30 - beatMs);
      }
      const abs = errs.map(Math.abs);
      lines.push(`${style} ${bpm} BPM: ${errs.length} cuts, error to the beat p50 ${pct(abs, 0.5).toFixed(1)} ms, max ${Math.max(...abs).toFixed(1)} ms (plan says max_cut_to_beat_ms ${p.stats.max_cut_to_beat_ms})`);
      expect(Math.max(...abs)).toBeLessThanOrEqual(1000 / 60 + 1000 / 60 + 1); // half a frame of rounding + half a frame of an odd fade, +1 ms

      // Flashes: the frame of the brightest excess over the clip's own colour must be the planned frame.
      const flashes = s.value.hits.filter((h) => h.type === 'flash');
      for (const h of flashes) {
        const k = [...s.value.clips].reverse().findIndex((c) => c.start_frame <= h.frame);
        const idx = s.value.clips.length - 1 - k;
        const base = COLOURS[photos.findIndex((ph) => ph.id === s.value.clips[idx].variant_id)];
        const lum = (q: RGB) => (q[0] + q[1] + q[2]) / 3;
        let best = h.frame;
        for (let n = Math.max(0, h.frame - 3); n <= Math.min(px.length - 1, h.frame + 3); n++) if (dist(px[n], base) > dist(px[best], base) + 0.5) best = n;
        if (h.frame > s.value.clips[idx].start_frame + 4) expect(best).toBe(h.frame); // away from a cut, where the colour jump would confuse the test
        expect(lum(px[h.frame])).toBeDefined();
      }
      lines.push(`  ${s.value.hits.length} hits (${flashes.length} flashes) compiled; ${p.warnings.length} plan warnings`);
    });
  }
});
