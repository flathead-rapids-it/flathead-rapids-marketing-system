// Builds build/ffmpeg-layer.zip: a Lambda layer holding one static ffmpeg for Linux arm64 (the Lambda CPU).
// Lambda mounts layers at /opt, so the binary ends up at /opt/bin/ffmpeg (what playback.ts runs).
// Source: John Van Sickle's static builds (GPLv3, includes libx264). The download is checked against a pinned
// SHA-256, so a changed file stops the build instead of shipping unseen. When the site publishes a new
// version the check fails: run `node scripts/build-ffmpeg-layer.mjs` again after updating URL and SHA below.
// Only ffmpeg is shipped (no ffprobe): the codec is read from `ffmpeg -i`, which keeps the layer small.
// Usage: node scripts/build-ffmpeg-layer.mjs [--from <ffmpeg-release-arm64-static.tar.xz>]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FFMPEG_URL = 'https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-arm64-static.tar.xz';
export const FFMPEG_SHA256 = 'f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1'; // ffmpeg 7.0.2
export const MAX_LAYER_ZIP_BYTES = 50 * 1024 * 1024; // Lambda: 50 MB zipped for a direct upload
export const MAX_UNZIPPED_BYTES = 250 * 1024 * 1024; // Lambda: 250 MB for the function and all layers together

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fromIdx = process.argv.indexOf('--from');
const stage = join(root, 'build', 'ffmpeg-layer');
const tarball = join(root, 'build', 'ffmpeg-arm64-static.tar.xz');
const out = join(root, 'build', 'ffmpeg-layer.zip');

mkdirSync(join(root, 'build'), { recursive: true });
if (fromIdx > 0) {
  copyFileSync(resolve(process.argv[fromIdx + 1]), tarball);
} else {
  const res = await fetch(FFMPEG_URL);
  if (!res.ok) throw new Error(`Download failed: ${res.status} ${FFMPEG_URL}`);
  writeFileSync(tarball, Buffer.from(await res.arrayBuffer()));
}
const sha = createHash('sha256').update(readFileSync(tarball)).digest('hex');
if (sha !== FFMPEG_SHA256) throw new Error(`ffmpeg download does not match the pinned SHA-256.\n  expected ${FFMPEG_SHA256}\n  got      ${sha}\nIf the site published a newer build, check it and update the URL and hash in this script.`);

const unpacked = join(root, 'build', 'ffmpeg-unpacked');
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked, { recursive: true });
execFileSync('tar', ['-xf', tarball, '-C', unpacked, '--strip-components=1'], { stdio: 'inherit' });
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'bin'), { recursive: true });
mkdirSync(join(stage, 'licenses'), { recursive: true });
copyFileSync(join(unpacked, 'ffmpeg'), join(stage, 'bin', 'ffmpeg'));
for (const f of ['GPLv3.txt', 'readme.txt']) copyFileSync(join(unpacked, f), join(stage, 'licenses', f));
chmodSync(join(stage, 'bin', 'ffmpeg'), 0o755);
rmSync(unpacked, { recursive: true, force: true });

// The binary must be Linux arm64: ELF header, machine 0xB7 (183) at byte 18.
const head = readFileSync(join(stage, 'bin', 'ffmpeg')).subarray(0, 20);
if (head.subarray(0, 4).toString('latin1') !== '\x7fELF' || head.readUInt16LE(18) !== 0xb7) throw new Error('bin/ffmpeg is not a Linux arm64 binary');

rmSync(out, { force: true });
execFileSync('zip', ['-q', '-r', '-9', out, 'bin', 'licenses'], { cwd: stage });
const zipped = statSync(out).size;
const unzipped = statSync(join(stage, 'bin', 'ffmpeg')).size;
if (zipped > MAX_LAYER_ZIP_BYTES || unzipped > MAX_UNZIPPED_BYTES) throw new Error(`Layer too big for Lambda: ${zipped} zipped, ${unzipped} unzipped`);
console.log(`Wrote ${out}: ${(zipped / 1048576).toFixed(1)} MB zipped, ${(unzipped / 1048576).toFixed(1)} MB unzipped, ELF arm64 checked.`);
