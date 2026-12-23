// Video playback copy: a browser-friendly MP4 with its index (moov) at the START, plus a poster frame.
// Phone .mov files keep the index at the END, so a browser must read nearly the whole file before it plays.
// The original is never changed. Keys are fixed per asset: playback/<id>.mp4 and posters/<id>.jpg.
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { Deps } from './routes/variants.js';

export const playbackKey = (assetId: string) => `playback/${assetId}.mp4`;
export const posterKey = (assetId: string) => `posters/${assetId}.jpg`;

/** shortcut: a video this big is skipped (logged, original still plays). /tmp holds the source and the copy. Raise the Lambda ephemeral storage to raise it. */
export const MAX_SOURCE_BYTES = 1_500_000_000;

export interface Probe {
  video: string | null; // codec name, e.g. "h264", "hevc"
  pixFmtOk: boolean; // 8-bit 4:2:0, the only kind every browser plays
  audio: string | null; // e.g. "aac"; null when there is no sound
}

/**
 * Reads the stream lines of `ffmpeg -i <file>` (stderr). No ffprobe in the layer: one binary keeps it small.
 * Cover-art streams ("attached pic") are not the video.
 */
export function parseProbe(stderr: string): Probe {
  const lines = stderr.split('\n').filter((l) => /^\s*Stream #/.test(l));
  const v = lines.find((l) => /: Video: /.test(l) && !/attached pic/.test(l));
  const a = lines.find((l) => /: Audio: /.test(l));
  return {
    video: v ? (/: Video: ([a-z0-9_]+)/i.exec(v)?.[1]?.toLowerCase() ?? null) : null,
    pixFmtOk: v ? /\byuvj?420p\b/.test(v) : false,
    audio: a ? (/: Audio: ([a-z0-9_]+)/i.exec(a)?.[1]?.toLowerCase() ?? null) : null,
  };
}

export type Plan = { video: 'copy' | 'encode'; audio: 'copy' | 'encode' | 'none'; action: 'remux' | 'reencode' };

/**
 * H.264 8-bit video and AAC audio are copied (seconds, no quality loss). Anything else
 * (HEVC, ProRes, 10-bit, PCM sound) is re-encoded, because Chrome and Firefox on Windows cannot play HEVC.
 */
export function decide(p: Probe): Plan {
  if (!p.video) throw new Error('no video stream found');
  const video = p.video === 'h264' && p.pixFmtOk ? 'copy' : 'encode';
  const audio = p.audio === null ? 'none' : p.audio === 'aac' ? 'copy' : 'encode';
  return { video, audio, action: video === 'copy' && audio !== 'encode' ? 'remux' : 'reencode' };
}

/** ffmpeg arguments for the playback copy. Maps one video and at most one audio stream: phone files carry extra data tracks that MP4 rejects. */
export function playbackArgs(plan: Plan, input: string, output: string): string[] {
  const args = ['-hide_banner', '-nostdin', '-y', '-i', input, '-map', '0:v:0'];
  if (plan.audio !== 'none') args.push('-map', '0:a:0');
  args.push('-c:v', plan.video === 'copy' ? 'copy' : 'libx264');
  if (plan.video === 'encode') args.push('-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p');
  if (plan.audio !== 'none') args.push('-c:a', plan.audio === 'copy' ? 'copy' : 'aac');
  args.push('-movflags', '+faststart', '-map_metadata:g', '-1', output);
  return args;
}

/** One frame near the start, 640 px wide, upright. `at` is seconds. */
export const posterArgs = (input: string, output: string, at: number): string[] => [
  '-hide_banner', '-nostdin', '-y', '-ss', String(at), '-i', input, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', output,
];

/** Runs ffmpeg. Resolves with stderr whatever the exit code when `allowFail` (probing exits 1 by design). */
export type Ffmpeg = (args: string[], allowFail?: boolean, timeoutMs?: number) => Promise<string>;

export const runFfmpeg: Ffmpeg = (args, allowFail = false, timeoutMs = 14 * 60 * 1000) =>
  new Promise((resolve, reject) => {
    execFile(process.env.FFMPEG_PATH ?? '/opt/bin/ffmpeg', args, { maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs }, (err, _out, stderr) => {
      if (err && !allowFail) return reject(new Error(`ffmpeg failed: ${String(stderr).slice(-600)}`));
      resolve(String(stderr));
    });
  });

type PlaybackDeps = Pick<Deps, 'db' | 's3' | 'bucket'> & { ffmpeg?: Ffmpeg };

/**
 * Makes the playback copy and poster for one video and records them. Safe to repeat: same keys, row upserted.
 * Returns what it did. Throws on failure (EventBridge retries, then the dead-letter queue).
 */
export async function makePlayback(d: PlaybackDeps, assetId: string, sourceKey: string): Promise<Plan['action']> {
  const ff = d.ffmpeg ?? runFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), 'playback-'));
  try {
    const src = join(dir, 'source');
    const out = join(dir, 'out.mp4');
    const poster = join(dir, 'poster.jpg');
    const got = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: sourceKey }));
    if ((got.ContentLength ?? 0) > MAX_SOURCE_BYTES) throw new Error(`video is ${got.ContentLength} bytes, over the ${MAX_SOURCE_BYTES} limit`);
    await pipeline(got.Body as NodeJS.ReadableStream, createWriteStream(src));

    const plan = decide(parseProbe(await ff(['-hide_banner', '-nostdin', '-i', src], true)));
    await ff(playbackArgs(plan, src, out));
    // A poster is nice to have: a failure there must not lose the playback copy.
    let hasPoster = true;
    try {
      await ff(posterArgs(src, poster, 1)).catch(() => ff(posterArgs(src, poster, 0)));
      await stat(poster);
    } catch (err) {
      hasPoster = false;
      console.error('playback poster failed', { assetId, err: String(err) });
    }

    // Poster first: the row (and so the portal) appears only once both files are in place.
    if (hasPoster) {
      await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: posterKey(assetId), Body: await readFile(poster), ContentType: 'image/jpeg' }));
    }
    await d.s3.send(
      new PutObjectCommand({ Bucket: d.bucket, Key: playbackKey(assetId), Body: createReadStream(out), ContentLength: (await stat(out)).size, ContentType: 'video/mp4' })
    );
    await d.db.query(
      `INSERT INTO asset_playback (asset_id, playback_key, poster_key, action) VALUES ($1, $2, $3, $4)
       ON CONFLICT (asset_id) DO UPDATE SET playback_key = EXCLUDED.playback_key, poster_key = EXCLUDED.poster_key, action = EXCLUDED.action`,
      [assetId, playbackKey(assetId), hasPoster ? posterKey(assetId) : null, plan.action]
    );
    return plan.action;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface CatalogEvent {
  'detail-type'?: string;
  detail?: { asset_id?: string; media_type?: string };
}

/** EventBridge entry: a video was cataloged. Skips anything that is not an active video or already has a copy. */
export async function handlePlayback(d: PlaybackDeps, event: CatalogEvent): Promise<Plan['action'] | 'skipped'> {
  const assetId = event.detail?.asset_id;
  if (event['detail-type'] !== 'catalog.asset.created' || !assetId || event.detail?.media_type !== 'video') {
    console.error('playback: skipped event', { type: event['detail-type'], media_type: event.detail?.media_type });
    return 'skipped';
  }
  const { rows } = await d.db.query("SELECT id, media_type, storage_key FROM media_assets WHERE id = $1 AND status = 'active'", [assetId]);
  const asset = rows[0];
  if (!asset || asset.media_type !== 'video') return 'skipped';
  const { rows: have } = await d.db.query('SELECT asset_id FROM asset_playback WHERE asset_id = $1', [assetId]);
  if (have[0]) return 'skipped';
  try {
    return await makePlayback(d, assetId, asset.storage_key);
  } catch (err) {
    console.error('playback failed', { assetId, err: String(err) });
    throw err;
  }
}
