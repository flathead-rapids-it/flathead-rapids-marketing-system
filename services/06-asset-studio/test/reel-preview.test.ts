// Preview with music: the argument builder (always runs) and a real ffmpeg mux (FFMPEG_PATH, or "ffmpeg"; skipped when none has libx264 and aac).
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { audioCopyKey, makePreview, previewArgs, reelPreviewKey } from '../src/reel-preview';
import { runFfmpeg } from '../src/playback';

describe('previewArgs', () => {
  it('copies the video, takes the sound from the track, cuts to the Reel length with a half-second fade out', () => {
    const a = previewArgs('v.mp4', 'a.m4a', 'o.mp4', { durationMs: 6700 });
    expect(a.join(' ')).toContain('-map 0:v:0 -map 1:a:0 -c:v copy');
    expect(a).toContain('afade=t=out:st=6.200:d=0.500');
    expect(a[a.indexOf('-t') + 1]).toBe('6.700');
    expect(a).not.toContain('-ss'); // the song starts at 0:00
  });
  it('a plan offset seeks into the track; a negative one delays it; a tiny Reel fades over half its length', () => {
    expect(previewArgs('v', 'a', 'o', { durationMs: 8000, offsetMs: 1500 }).join(' ')).toContain('-i v -ss 1.500 -i a');
    expect(previewArgs('v', 'a', 'o', { durationMs: 8000, offsetMs: -250 }).join(' ')).toContain('adelay=250:all=1,afade');
    expect(previewArgs('v', 'a', 'o', { durationMs: 600 }).join(' ')).toContain('afade=t=out:st=0.300:d=0.300');
  });
  it('keys: a separate preview file, never the final one', () => {
    expect(reelPreviewKey('x')).toBe('reels/x-preview.mp4');
    expect(audioCopyKey('555')).toBe('audio/555');
  });
});

describe('makePreview without a copy', () => {
  const miss = { send: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); } } as any;
  it('does nothing when the Reel has no track or the copy is missing', async () => {
    const ffmpeg = jest.fn();
    expect(await makePreview({ s3: miss, bucket: 'b', ffmpeg }, null, 'v', '/tmp', 'id', { durationMs: 3000 })).toBe('no_audio');
    expect(await makePreview({ s3: miss, bucket: 'b', ffmpeg }, '555', 'v', '/tmp', 'id', { durationMs: 3000 })).toBe('no_audio');
    expect(ffmpeg).not.toHaveBeenCalled();
  });
});

const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const probe = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const have = probe.status === 0 && /libx264/.test(probe.stdout) && /\baac\b/.test(probe.stdout);
const maybe = have ? describe : describe.skip;
const ff = (args: string[]) => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28 });
const info = (file: string) => spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
const frames = (file: string) => Number(/frame=\s*(\d+)/g.exec(spawnSync(bin, ['-hide_banner', '-nostdin', '-i', file, '-map', '0:v:0', '-f', 'null', '-'], { encoding: 'utf8' }).stderr.split('\r').join('\n'))?.[1]);
/** RMS of the decoded mono sound between from and to seconds. */
const rms = (file: string, from: number, to: number) => {
  const raw = ff(['-ss', String(from), '-t', String(to - from), '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  const n = raw.length / 4;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += raw.readFloatLE(i * 4) ** 2;
  return Math.sqrt(sum / n);
};

maybe('real ffmpeg mux', () => {
  let dir: string;
  let video: string;
  let track: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'reel-preview-'));
    video = join(dir, 'final.mp4');
    track = join(dir, 'track.m4a');
    // A silent 6.7 s Reel, like the render makes (no sound stream), and a 20 s tone standing in for the Meta preview.
    ff(['-f', 'lavfi', '-i', 'color=c=red:s=1080x1920:r=30', '-t', '6.7', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', video]);
    ff(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '20', '-c:a', 'aac', '-b:a', '48k', track]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = async (o: { durationMs: number; offsetMs?: number }) => {
    let stored: Buffer | null = null;
    const s3 = {
      send: async (cmd: any) => {
        if (cmd.constructor.name === 'GetObjectCommand') {
          expect(cmd.input.Key).toBe('audio/555');
          return { ContentLength: readFileSync(track).length, Body: createReadStream(track) };
        }
        const chunks: Buffer[] = [];
        for await (const c of cmd.input.Body as Readable) chunks.push(Buffer.from(c));
        expect(cmd.input.Key).toBe('reels/rid-preview.mp4');
        stored = Buffer.concat(chunks);
        return {};
      },
    } as any;
    const result = await makePreview({ s3, bucket: 'b', ffmpeg: runFfmpeg }, '555', video, dir, 'rid', o);
    const out = join(dir, `stored-${o.durationMs}-${o.offsetMs ?? 0}.mp4`);
    writeFileSync(out, stored!);
    return { result, out };
  };

  beforeAll(() => { process.env.FFMPEG_PATH = bin; });

  it('one MP4 with the same video frames, sound from 0:00, the Reel length, and a fade out; the final file is untouched', async () => {
    const before = readFileSync(video);
    const { result, out } = await run({ durationMs: 6700 });
    expect(result).toBe('made');
    const rep = info(out);
    expect(rep).toMatch(/Video: h264/);
    expect(rep).toMatch(/Audio: aac/);
    expect(rep).toMatch(/1080x1920/);
    const dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(rep)!;
    const sec = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
    expect(Math.abs(sec - 6.7)).toBeLessThan(0.08);
    expect(frames(out)).toBe(frames(video)); // video stream copied: every cut on the same frame
    expect(rms(out, 0.05, 0.25)).toBeGreaterThan(0.06); // sound at the very start
    expect(rms(out, 6.6, 6.65)).toBeLessThan(rms(out, 1, 1.2) / 3); // faded out at the end
    expect(readFileSync(video).equals(before)).toBe(true);
    expect(info(video)).not.toMatch(/Audio:/);
  });

  it('a shorter Reel cuts the track; a track shorter than the Reel just ends', async () => {
    const { out } = await run({ durationMs: 3000 });
    const dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(info(out))!;
    expect(Math.abs(Number(dur[2]) * 60 + Number(dur[3]) - 3)).toBeLessThan(0.08);
  });
});
