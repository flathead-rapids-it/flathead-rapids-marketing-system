// Job 'video_variant': one 9:16 ad video from a Reel master.
//   1 claim the row and check consent (fail closed)   2 get the clean master (no overlays, no music)
//   3 encode for the slot's profile                    4 run the file checks (V4) and the slot rules (V0)
//   5 poster, upload, write the row: valid, valid_unverified, invalid, or failed.
// 9:16 only. A slot with another ratio is blocked 'needs_reframe' (V3b adds crop and blur-fill).
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { planChecks, slotStatus, type CheckResult } from '@frys/ad-specs';
import { buildFileInfo, fileChecks } from '../creative-checks/index.js';
import { posterArgs, runFfmpeg } from '../playback.js';
import { MAX_SOURCE_BYTES } from '../reel-args.js';
import { block, claim, fail, finish, isLoaded, JobError, variantKey, type JobHandler, type RenderDeps } from './common.js';
import { ensureCleanRender } from './clean.js';
import { encodeArgs, profileFor } from './encode.js';

/** Bytes read from the front of the file for the box walk. moov is first (+faststart); the P0 spike's was 13 KB. */
export const HEAD_BYTES = 2 * 1024 * 1024;

export type VideoDeps = RenderDeps & {
  /** The clean master step. Tests replace it; the default makes a Reel render. */
  clean?: typeof ensureCleanRender;
};

async function head(path: string, n: number): Promise<Buffer> {
  const f = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await f.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

export const videoVariantJob: JobHandler = async (d: VideoDeps, job) => {
  const got = await claim(d, job.variant_id);
  if (!isLoaded(got)) return got;
  const { variant, master, slot } = got;
  const id = variant.id as string;

  // What V3a cannot make yet. These are blocked (a person or a later slice can act), not failed.
  if (slot.kind !== 'video') return block(d, id, 'not_a_video_slot');
  if (slot.ratio.w * 16 !== slot.ratio.h * 9) return block(d, id, 'needs_reframe');
  if (master.kind !== 'video') return block(d, id, 'source_not_supported');
  if (master.audio_policy !== 'none') return block(d, id, 'audio_not_supported'); // music mixing is not in V3a

  const ff = d.ffmpeg ?? runFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), 'creative-'));
  try {
    const clean = await (d.clean ?? ensureCleanRender)(d, master);
    const src = join(dir, 'clean.mp4');
    const out = join(dir, 'out.mp4');
    const poster = join(dir, 'poster.jpg');

    const obj = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: clean.key }));
    if ((obj.ContentLength ?? 0) > MAX_SOURCE_BYTES) throw new JobError('The clean video is too large to convert here');
    await pipeline(obj.Body as NodeJS.ReadableStream, createWriteStream(src));

    const profile = profileFor(slot.profile);
    await ff(encodeArgs({ src, out, profile, size: slot.size }));

    const bytes = (await stat(out)).size;
    const stderr = await ff(['-hide_banner', '-nostdin', '-i', out], true);
    // Our own args write constant frame rate (-r with -fps_mode cfr): that is the evidence for the cfr rule. ffmpeg 7.0.2 prints no frame count for stream copy.
    const info = buildFileInfo({ stderr, bytes, head: await head(out, HEAD_BYTES), encodedCfr: true });

    // Words are checked when a plan is made (copy edits never re-render), so only the audio-rights rule runs here.
    const plan: CheckResult[] = planChecks(slot, { audio_policy: master.audio_policy }).filter((c) => c.id === 'audio_rights');
    const checks = [...plan, ...fileChecks({ slot, info, audio_policy: master.audio_policy })];
    const status = slotStatus(slot, checks);

    let hasPoster = true;
    try {
      await ff(posterArgs(out, poster, 1));
      await stat(poster);
    } catch (err) {
      hasPoster = false; // a poster is nice to have; it must not lose the video
      console.error('creative poster failed', { id, err: String(err) });
    }
    const w = info.width ?? slot.size.w;
    const h = info.height ?? slot.size.h;
    const key = variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'mp4');
    const posterKey = hasPoster ? variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'jpg') : null;
    // Poster first, video second, row last: the row names a file only when it is in place.
    if (posterKey) await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: posterKey, Body: await readFile(poster), ContentType: 'image/jpeg' }));
    await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: key, Body: createReadStream(out), ContentLength: bytes, ContentType: 'video/mp4' }));
    await finish(d, id, {
      status, profile, storage_key: key, poster_key: posterKey, width: info.width ?? null, height: info.height ?? null,
      duration_ms: info.durationMs ?? null, size_bytes: bytes, checks,
    });
    return 'done';
  } catch (err) {
    // A job never throws for its own failure: a repeat would re-run a long ffmpeg. The row says what happened; a new request retries it.
    console.error('creative video failed', { id, permanent: err instanceof JobError, err: String(err) });
    await fail(d, id, err instanceof JobError ? err.message : 'The video could not be made. Ask for the size again.');
    return 'failed';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
