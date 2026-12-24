// Job 'video_variant' for what V3a cannot make: a slot that is not 9:16, or a clip or photo master (Tier A reframing).
//   clip master   the clip itself (start_ms to end_ms of the Library video)
//   photo master  the photo, shown as a still video (6 s or the slot minimum)
//   Reel master   a one-clip Reel (reel_renders.kind 'video'): its clean render. A SLIDESHOW Reel is not made here: each photo is
//                 framed for 9:16 by itself, and a crop of the finished file cuts faces. It waits for Tier B and comes back
//                 blocked 'unsupported_until_tb', never valid.
// Per row: crop around the focal box or blur-fill (marked 'reframed'), trim to the slot's longest length (on the last whole beat when the
// Reel spec has a beat plan, read only), encode for the slot, V4 file checks, one re-encode when a bitrate floor was missed.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { getSlot, planChecks, slotStatus, type CheckResult, type SlotSpec } from '@frys/ad-specs';
import { buildFileInfo, fileChecks } from '../../creative-checks/index.js';
import { isUuid } from '../../creatives/master.js';
import { posterArgs, runFfmpeg } from '../../playback.js';
import { MAX_SOURCE_BYTES, parseMediaInfo } from '../../reel-args.js';
import { block, claim, fail, finish, isLoaded, JobError, variantKey, type JobHandler, type RenderDeps } from '../common.js';
import { ensureCleanRender } from '../clean.js';
import { profileFor, type Profile } from '../encode.js';
import { HEAD_BYTES, videoVariantJob } from '../video.js';
import { firstRate, floorRate, reframeArgs } from './args.js';
import { durationLimits, fitPlan, stillMs, trimPlan, type FracBox } from './fit.js';

export type ReframeDeps = RenderDeps & { clean?: typeof ensureCleanRender };

/** Why a row is blocked here, as written in creative_variants.blocked_reason. */
export const BLOCK = {
  slideshow: 'unsupported_until_tb',
  tooShort: 'too_short',
} as const;

const OUT_FPS: Record<Profile, number> = { std30: 30, amazon2997: 30000 / 1001 };
const is916 = (s: SlotSpec) => s.ratio.w * 16 === s.ratio.h * 9;

/** The master source kinds that skip the 9:16 job (V3a) even for a 9:16 slot: they need a crop, not a copy of a finished Reel. */
const REFRAME_SOURCES = new Set(['clip', 'photo']);

/**
 * The entry in the dispatcher for 'video_variant'. A 9:16 slot from a Reel master stays with V3a. Everything else
 * (a wide or square slot, a clip or photo master) goes to the reframe job. A row it cannot find goes to V3a, which skips it.
 */
export const videoRouterJob: JobHandler = async (d, job) => {
  const { rows: v } = await d.db.query('SELECT slot_id, master_id FROM creative_variants WHERE id = $1', [job.variant_id]);
  const row = v[0];
  if (!row) return videoVariantJob(d, job);
  const slot = getSlot(row.slot_id);
  const { rows: m } = await d.db.query('SELECT source FROM creative_masters WHERE id = $1', [row.master_id]);
  const kind = m[0]?.source?.kind;
  if (slot && (!is916(slot) || REFRAME_SOURCES.has(kind))) return reframeVariantJob(d, job);
  return videoVariantJob(d, job);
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

async function download(d: RenderDeps, key: string, to: string, maxBytes = MAX_SOURCE_BYTES): Promise<void> {
  const obj = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: key }));
  if ((obj.ContentLength ?? 0) > maxBytes) throw new JobError('The source file is too large to convert here');
  await pipeline(obj.Body as NodeJS.ReadableStream, createWriteStream(to));
}

async function libraryAsset(d: RenderDeps, id: unknown, type: 'video' | 'photo'): Promise<{ storage_key: string }> {
  if (!isUuid(id)) throw new JobError('The source of this creative is not usable');
  const { rows } = await d.db.query("SELECT media_type, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [id]);
  const a = rows[0];
  if (!a || a.media_type !== type) throw new JobError(type === 'video' ? 'The video is no longer in the Library' : 'The photo is no longer in the Library');
  if (Number(a.size_bytes) > MAX_SOURCE_BYTES) throw new JobError('The source file is too large to convert here');
  return a;
}

interface Source {
  input: 'video' | 'image';
  file: string;
  w: number;
  h: number;
  startMs: number;
  srcMs: number;
  beatMs: number | null;
}

/** The longest side of a photo we keep: a 4000 px photo is plenty for a 1920 px frame. */
const MAX_PHOTO_SIDE = 4096;

/** Fetches the source into `dir` and reads its size. Returns a block reason instead when this master cannot be made here. */
async function loadSource(d: ReframeDeps, ff: (a: string[], f?: boolean) => Promise<string>, master: any, slot: SlotSpec, dir: string): Promise<Source | string> {
  const src = master.source ?? {};
  const probe = async (file: string) => {
    const info = parseMediaInfo(await ff(['-hide_banner', '-nostdin', '-i', file], true));
    if (!info.video || !info.width || !info.height) throw new JobError('No video found in the source');
    return info;
  };
  if (src.kind === 'clip') {
    const a = await libraryAsset(d, src.asset_id, 'video');
    const file = join(dir, 'source');
    await download(d, a.storage_key, file);
    const info = await probe(file);
    if (!Number.isInteger(src.start_ms) || !Number.isInteger(src.end_ms) || src.end_ms <= src.start_ms) throw new JobError('The clip times are not usable');
    if (info.durationMs !== null && src.end_ms > info.durationMs + 50) throw new JobError('The clip end is past the end of the video');
    return { input: 'video', file, w: info.width, h: info.height, startMs: src.start_ms, srcMs: src.end_ms - src.start_ms, beatMs: null };
  }
  if (src.kind === 'photo') {
    const a = await libraryAsset(d, src.asset_id, 'photo');
    const raw = join(dir, 'photo-raw');
    await download(d, a.storage_key, raw);
    // sharp turns the picture upright (EXIF) so the focal box and the crop mean the same thing as in the Library.
    const { data, info } = await sharp(await readFile(raw)).rotate().resize({ width: MAX_PHOTO_SIDE, height: MAX_PHOTO_SIDE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
    const file = join(dir, 'photo.jpg');
    await writeFile(file, data);
    return { input: 'image', file, w: info.width, h: info.height, startMs: 0, srcMs: stillMs(durationLimits(slot.rules)), beatMs: null };
  }
  if (src.kind === 'reel' && isUuid(src.reel_render_id)) {
    const { rows } = await d.db.query('SELECT kind, spec FROM reel_renders WHERE id = $1', [src.reel_render_id]);
    if (!rows.length) throw new JobError('The Reel behind this creative is gone');
    if (rows[0].kind !== 'video') return BLOCK.slideshow;
    const clean = await (d.clean ?? ensureCleanRender)(d, master);
    const file = join(dir, 'source');
    await download(d, clean.key, file);
    const info = await probe(file);
    const beatMs = Number(rows[0].spec?.beat?.beat_ms); // read only: the Reel spec is never written
    return { input: 'video', file, w: info.width, h: info.height, startMs: 0, srcMs: info.durationMs ?? 0, beatMs: beatMs > 0 ? beatMs : null };
  }
  return 'source_not_supported';
}

const reframedNote = (why: string): CheckResult =>
  ({
    id: 'reframed', rule: null, level: 'warn', ok: false, tag: 'house',
    message: why === 'focal_outside_crop'
      ? 'Reframed: the people would be cut by a crop, so the whole picture sits over a blurred copy of itself'
      : 'Reframed: a crop would keep too little of the picture, so the whole picture sits over a blurred copy of itself',
    evidence: why,
  }) as unknown as CheckResult; // 'reframed' is a house note, not one of ad-specs' check ids. It never blocks (warn).

export const reframeVariantJob: JobHandler = async (d: ReframeDeps, job) => {
  const got = await claim(d, job.variant_id);
  if (!isLoaded(got)) return got;
  const { variant, master, slot } = got;
  const id = variant.id as string;

  if (slot.kind !== 'video') return block(d, id, 'not_a_video_slot');
  if (master.audio_policy !== 'none') return block(d, id, 'audio_not_supported');

  const ff = d.ffmpeg ?? runFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), 'creative-rf-'));
  try {
    const src = await loadSource(d, ff, master, slot, dir);
    if (typeof src === 'string') return block(d, id, src);

    const profile = profileFor(slot.profile);
    const fps = OUT_FPS[profile];
    const limits = durationLimits(slot.rules);
    const trim = trimPlan(src.srcMs, limits, src.beatMs, fps);
    if (!trim.ok) return block(d, id, BLOCK.tooShort);

    const focal: FracBox | null = master.focal?.box ?? null;
    const fit = fitPlan({ w: src.w, h: src.h }, slot, focal);
    const floor = (slot.rules.find((r) => r.check === 'bitrate' && (r.value as any)?.minKbps) as any)?.value?.minKbps as number | undefined ?? null;

    const out = join(dir, 'out.mp4');
    const poster = join(dir, 'poster.jpg');
    const base = { src: src.file, out, input: src.input, startMs: src.startMs, frames: trim.frames, fit, profile, size: slot.size } as const;

    const measure = async () => {
      const bytes = (await stat(out)).size;
      const stderr = await ff(['-hide_banner', '-nostdin', '-i', out], true);
      // Our own args write constant frame rate (-r with -fps_mode cfr): that is the evidence for the cfr rule.
      return { bytes, info: buildFileInfo({ stderr, bytes, head: await head(out, HEAD_BYTES), encodedCfr: true }) };
    };

    await ff(reframeArgs({ ...base, rate: firstRate(floor) }));
    let m = await measure();
    // A quality target cannot promise a bitrate: a mostly still picture can land under the vendor floor. Measured miss: one near-CBR re-encode.
    if (floor && profile !== 'amazon2997' && (m.info.videoKbps ?? 0) < floor) {
      await ff(reframeArgs({ ...base, rate: floorRate(floor) }));
      m = await measure();
    }
    const { bytes, info } = m;

    const plan: CheckResult[] = planChecks(slot, { audio_policy: master.audio_policy }).filter((c) => c.id === 'audio_rights');
    const checks: CheckResult[] = [...plan, ...fileChecks({ slot, info, audio_policy: master.audio_policy })];
    if (fit.mode === 'blurfill') checks.push(reframedNote(fit.why));
    const status = slotStatus(slot, checks);

    let hasPoster = true;
    try {
      await ff(posterArgs(out, poster, 1));
      await stat(poster);
    } catch (err) {
      hasPoster = false;
      console.error('creative poster failed', { id, err: String(err) });
    }
    const w = info.width ?? slot.size.w;
    const h = info.height ?? slot.size.h;
    const key = variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'mp4');
    const posterKey = hasPoster ? variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'jpg') : null;
    if (posterKey) await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: posterKey, Body: await readFile(poster), ContentType: 'image/jpeg' }));
    await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: key, Body: createReadStream(out), ContentLength: bytes, ContentType: 'video/mp4' }));
    await finish(d, id, {
      status, profile, storage_key: key, poster_key: posterKey, width: info.width ?? null, height: info.height ?? null,
      duration_ms: info.durationMs ?? null, size_bytes: bytes, checks,
    });
    return 'done';
  } catch (err) {
    console.error('creative reframe failed', { id, permanent: err instanceof JobError, err: String(err) });
    await fail(d, id, err instanceof JobError ? err.message : 'The video could not be made. Ask for the size again.');
    return 'failed';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
