// Shared helpers for the frame-accuracy tests: run the real ffmpeg, make synthetic photos and clips, read frames back.
// ffmpeg comes from FFMPEG_PATH or the PATH. Tests that need it skip when it is missing or lacks libx264, aac, xfade or zoompan.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const enc = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const fil = spawnSync(bin, ['-hide_banner', '-filters'], { encoding: 'utf8' });
export const haveFfmpeg = enc.status === 0 && /libx264/.test(enc.stdout) && /\baac\b/.test(enc.stdout) && /\bxfade\b/.test(fil.stdout) && /\bzoompan\b/.test(fil.stdout);
export const maybe = haveFfmpeg ? describe : describe.skip;
export const version = spawnSync(bin, ['-version'], { encoding: 'utf8' }).stdout?.split('\n')[0] ?? 'none';

export const ff = (args: string[]): Buffer => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 30 });
export const info = (file: string): string => spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
export const tmp = (): { dir: string; done: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), 'reel-acc-'));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
};

export type RGB = [number, number, number];

/** A 1080x1920 JPEG of one colour. */
export function solidPhoto(file: string, rgb: RGB): void {
  const hex = rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  ff(['-f', 'lavfi', '-i', `color=c=0x${hex}:s=1080x1920`, '-frames:v', '1', file]);
}

/** Each output frame squeezed to one RGB pixel. */
export function colours(file: string): RGB[] {
  const raw = ff(['-i', file, '-vf', 'scale=1:1:flags=area,format=rgb24', '-f', 'rawvideo', '-']);
  const out: RGB[] = [];
  for (let i = 0; i + 2 < raw.length; i += 3) out.push([raw[i], raw[i + 1], raw[i + 2]]);
  return out;
}

/** Full-size grey frames, one Buffer per frame. */
export function greyFrames(file: string, w = 1080, h = 1920): Buffer[] {
  const raw = ff(['-i', file, '-vf', 'format=gray', '-f', 'rawvideo', '-']);
  const size = w * h;
  const out: Buffer[] = [];
  for (let i = 0; i + size <= raw.length; i += size) out.push(raw.subarray(i, i + size));
  return out;
}

export const dist = (a: RGB, b: RGB): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const nearest = (p: RGB, palette: RGB[]): number => palette.reduce((best, c, i) => (dist(p, c) < dist(p, palette[best]) ? i : best), 0);

export const pct = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
