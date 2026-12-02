// Runs the real ffmpeg (FFMPEG_PATH, or "ffmpeg" on the PATH). Skipped when none with libx264 is found.
// Checks what unit tests cannot: the filter graph runs, the output meets the target spec, and cuts land on the planned frame.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOutput, parseMediaInfo, slideshowArgs, slideshowTimeline, videoArgs } from '../src/reel-args';

const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const probe = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const have = probe.status === 0 && /libx264/.test(probe.stdout) && /\baac\b/.test(probe.stdout);
const maybe = have ? describe : describe.skip;

const ff = (args: string[]) => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28 });
const info = (file: string) => spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
const UUID = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

/** One RGB pixel per output frame (the whole picture squeezed to 1x1). */
function colours(file: string): number[][] {
  const raw = ff(['-i', file, '-vf', 'scale=1:1:flags=area,format=rgb24', '-f', 'rawvideo', '-']);
  const out: number[][] = [];
  for (let i = 0; i + 2 < raw.length; i += 3) out.push([raw[i], raw[i + 1], raw[i + 2]]);
  return out;
}
const dominant = (p: number[]) => (p[0] > 200 && p[1] < 60 && p[2] < 60 ? 'red' : p[1] > 200 && p[0] < 60 && p[2] < 60 ? 'green' : p[2] > 200 && p[0] < 60 && p[1] < 60 ? 'blue' : 'mix');

maybe('real ffmpeg', () => {
  let dir: string;
  const photos = [['red', 'ff0000'], ['green', '00ff00'], ['blue', '0000ff']].map(([c, hex]) => ({ c, hex, file: '' })); // ffmpeg's own 'green' is only 50% bright
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'reel-test-'));
    for (const p of photos) {
      p.file = join(dir, `${p.c}.jpg`);
      ff(['-f', 'lavfi', '-i', `color=c=0x${p.hex}:s=1080x1920`, '-frames:v', '1', p.file]);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const render = (fade_ms: number, motion: 'still' | 'zoom_in' | 'pan' = 'still') => {
    const spec = { photos: photos.map((p) => ({ variant_id: UUID, ms: 2000 })), motion, fade_ms } as const;
    const out = join(dir, `show-${fade_ms}-${motion}.mp4`);
    ff(slideshowArgs(spec, photos.map((p) => p.file), out));
    return { out, tl: slideshowTimeline([2000, 2000, 2000], fade_ms) };
  };
  const meets = (out: string, ms: number) => checkOutput(parseMediaInfo(info(out)), ms, statSync(out).size, readFileSync(out).subarray(0, 65536));

  it('hard cuts land on exactly the planned frames and the file meets the target spec', () => {
    const { out, tl } = render(0);
    expect(tl.totalFrames).toBe(180);
    expect(meets(out, 6000)).toEqual([]);
    const c = colours(out).map(dominant);
    expect(c).toHaveLength(180);
    expect(c.indexOf('red')).toBe(0);
    expect(c.indexOf('green')).toBe(60);
    expect(c.indexOf('blue')).toBe(120);
    expect(c[59]).toBe('red');
    expect(c[119]).toBe('green');
  });

  it('fades start at the planned frame and finish a fade later', () => {
    const { out, tl } = render(500);
    expect(tl.offsets).toEqual([45, 90]);
    expect(meets(out, 5000)).toEqual([]);
    const c = colours(out).map(dominant);
    expect(c).toHaveLength(150);
    expect(c[44]).toBe('red');
    expect(c[45 + 7]).toBe('mix'); // inside the fade
    expect(c[45 + 15]).toBe('green'); // done
    expect(c[89]).toBe('green');
    expect(c[90 + 15]).toBe('blue');
  });

  it('zoom and pan render and still meet the spec', () => {
    expect(meets(render(500, 'zoom_in').out, 5000)).toEqual([]);
    expect(meets(render(500, 'pan').out, 5000)).toEqual([]);
  });

  it('video: trims, crops and keeps the file spec-clean, with and without sound', () => {
    const src = join(dir, 'src.mp4');
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=25:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
    const spec = { asset_id: UUID, start_ms: 1000, end_ms: 5000, crop: { x: 0, y: 0, w: 1080, h: 1920 } };
    const withSound = join(dir, 'v1.mp4');
    ff(videoArgs(spec, true, src, withSound));
    expect(meets(withSound, 4000)).toEqual([]);

    const silent = join(dir, 'silent.mp4');
    ff(['-i', src, '-an', '-c:v', 'copy', silent]);
    const noSound = join(dir, 'v2.mp4');
    ff(videoArgs({ ...spec, crop: { x: 100, y: 0, w: 900, h: 1600 } }, false, silent, noSound));
    expect(meets(noSound, 4000)).toEqual([]);
    expect(colours(noSound)).toHaveLength(120);
  });
});
