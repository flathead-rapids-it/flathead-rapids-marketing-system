// Job 'video_variant': one 9:16 ad video from a Reel master.
//   1 claim the row and check consent (fail closed)   2 get the clean master (no overlays, no music)
//   3 draw the master's overlays and logo, encode for the slot's profile
//   4 run the words check, the file checks (V4) and the slot rules (V0)
//   5 poster, upload, write the row: valid, valid_unverified, invalid, or failed.
// 9:16 only. A slot with another ratio is blocked 'needs_reframe' (V3b adds crop and blur-fill).
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { buildFileInfo, checkVariantWords, fileChecks, today } from '../creative-checks/index.js';
import { runFfmpeg } from '../playback.js';
import { MAX_SOURCE_BYTES, parseMediaInfo } from '../reel-args.js';
import { block, claim, fail, head, HEAD_BYTES, isLoaded, JobError, publishVariant, type JobHandler, type RenderDeps } from './common.js';
import { ensureCleanRender } from './clean.js';
import { bitrateFloor, encodeArgs, encodeMeasured, profileFor } from './encode.js';
import { placeOverlays } from './overlays.js';

export { HEAD_BYTES };

export type VideoDeps = RenderDeps & {
  /** The clean master step. Tests replace it; the default makes a Reel render. */
  clean?: typeof ensureCleanRender;
};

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

    // Overlays and the logo are drawn here, not in the clean file (H3). They end with the file, so the probe gives the length.
    const lengthMs = (master.overlays ?? []).length ? parseMediaInfo(await ff(['-hide_banner', '-nostdin', '-i', src], true)).durationMs ?? undefined : undefined;
    const placed = await placeOverlays(d, master, slot, dir, lengthMs);

    const profile = profileFor(slot.profile);
    const { info } = await encodeMeasured(
      bitrateFloor(slot), profile,
      (rate) => ff(encodeArgs({ src, out, profile, size: slot.size, overlays: placed.files, rate })).then(() => undefined),
      async () => {
        const bytes = (await stat(out)).size;
        const stderr = await ff(['-hide_banner', '-nostdin', '-i', out], true);
        // Our own args write constant frame rate (-r with -fps_mode cfr): that is the evidence for the cfr rule. ffmpeg 7.0.2 prints no frame count for stream copy.
        return { info: buildFileInfo({ stderr, bytes, head: await head(out, HEAD_BYTES), encodedCfr: true }) };
      }
    );

    const checks = [...checkVariantWords(slot, master, { overlayBoxes: placed.boxes, now: today() }), ...fileChecks({ slot, info, audio_policy: master.audio_policy })];
    return await publishVariant(d, { variant, master, slot, ff, out, poster, info, checks, profile, label: 'creative' });
  } catch (err) {
    // A job never throws for its own failure: a repeat would re-run a long ffmpeg. The row says what happened; a new request retries it.
    console.error('creative video failed', { id, permanent: err instanceof JobError, err: String(err) });
    await fail(d, id, err instanceof JobError ? err.message : 'The video could not be made. Ask for the size again.');
    return 'failed';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
