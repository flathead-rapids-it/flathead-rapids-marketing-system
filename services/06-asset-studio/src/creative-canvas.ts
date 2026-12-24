// Creative job for a slideshow Reel at another shape (4:5, 1:1, 16:9): the Reel is rendered again from its source photos at the slot's
// size (reel-canvas.ts, reel-render.ts), then encoded for the slot's profile exactly like a 9:16 variant (creative-render/encode.ts).
// Lives outside creative-render/ so it does not touch the files V2 and V3b are changing. dispatch.ts has one line that wraps the
// video job with `withSlideshowCanvas`: a slideshow Reel on a non-9:16 video slot comes here, everything else goes to the wrapped job.
// Music is never added (audio_policy none only). The master's overlays are laid out inside the slot's safe box.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSlot, planChecks, slotStatus, type CheckResult, type SlotSpec } from '@frys/ad-specs';
import { buildFileInfo, fileChecks } from './creative-checks/index.js';
import { block, claim, fail, finish, isLoaded, JobError, variantKey, type JobHandler, type RenderDeps } from './creative-render/common.js';
import { cleanRenderId } from './creative-render/clean.js';
import { encodeArgs, profileFor } from './creative-render/encode.js';
import { isUuid } from './creatives/master.js';
import { posterArgs, runFfmpeg } from './playback.js';
import { MAX_SOURCE_BYTES, type CanvasSpec } from './reel-args.js';
import { canvasProblem } from './reel-canvas.js';
import { checkOverlays } from './reel-overlays-check.js';
import { renderReel, reelKey } from './reel-render.js';

export const CANVAS_CREATOR = 'system:creative-canvas';
const HEAD_BYTES = 2 * 1024 * 1024;

export type CanvasDeps = RenderDeps & {
  /** Tests replace the Reel render. */
  render?: typeof renderReel;
};

/** True when this variant is a slideshow Reel on a video slot that is not 9:16. Reads only; the claim is made by the job that runs. */
export async function wantsSlideshowCanvas(d: RenderDeps, variantId: string): Promise<boolean> {
  const { rows } = await d.db.query('SELECT master_id, slot_id FROM creative_variants WHERE id = $1', [variantId]);
  const slot = rows[0] ? getSlot(rows[0].slot_id) : undefined;
  if (!slot || slot.kind !== 'video' || slot.ratio.w * 16 === slot.ratio.h * 9) return false;
  const { rows: m } = await d.db.query('SELECT kind, source FROM creative_masters WHERE id = $1', [rows[0].master_id]);
  const src = m[0]?.source;
  if (m[0]?.kind !== 'video' || src?.kind !== 'reel' || !isUuid(src.reel_render_id)) return false;
  const { rows: r } = await d.db.query('SELECT kind FROM reel_renders WHERE id = $1', [src.reel_render_id]);
  return r[0]?.kind === 'slideshow';
}

/** Where overlays may sit: the slot's own safe zones (all must hold, so the smallest overlap), else null and the render uses its default inset. */
export function slotSafeBox(slot: SlotSpec): CanvasSpec['safe'] | undefined {
  const zones = slot.safe_zones.map((z) => z.box);
  if (!zones.length) return undefined;
  const x1 = Math.max(...zones.map((b) => b.x));
  const y1 = Math.max(...zones.map((b) => b.y));
  const x2 = Math.min(...zones.map((b) => b.x + b.w));
  const y2 = Math.min(...zones.map((b) => b.y + b.h));
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : undefined;
}

/** The row id of this master's render at this size and media version. Same input, same row and same file (reels/<id>.mp4). */
export const canvasRenderId = (masterId: string, mediaVersion: number, w: number, h: number): string => cleanRenderId(`${masterId}:${w}x${h}`, mediaVersion);

/** Makes (or finds) the Reel render at the slot's size. Throws JobError for a problem a retry cannot fix. */
export async function ensureCanvasRender(d: CanvasDeps, master: any, slot: SlotSpec): Promise<{ id: string; key: string }> {
  const src = master.source;
  if (!src || src.kind !== 'reel' || !isUuid(src.reel_render_id)) throw new JobError('Only a Reel can be made into ad videos so far');
  const canvas: CanvasSpec = { w: slot.size.w, h: slot.size.h, ...(slotSafeBox(slot) ? { safe: slotSafeBox(slot) } : {}) };
  const id = canvasRenderId(master.id, Number(master.media_version), canvas.w, canvas.h);

  const have = await d.db.query('SELECT status FROM reel_renders WHERE id = $1', [id]);
  if (!have.rows.length) {
    const orig = await d.db.query('SELECT kind, spec, duration_ms FROM reel_renders WHERE id = $1', [src.reel_render_id]);
    const o = orig.rows[0];
    if (!o) throw new JobError('The Reel behind this creative is gone');
    if (o.kind !== 'slideshow') throw new JobError('Only a photo slideshow can be made at this size so far');
    const { rows: mo } = await d.db.query('SELECT overlays FROM creative_masters WHERE id = $1', [master.id]);
    const ov = checkOverlays(mo[0]?.overlays ?? [], Number(o.duration_ms ?? 0) || Number.MAX_SAFE_INTEGER);
    if (!ov.ok) throw new JobError(`The overlays of this creative cannot be drawn: ${ov.message}`);
    // Our own spec: the Reel's photos, framing and timing; the master's overlays; the target canvas. No music (the row has no audio_id).
    const spec = { ...o.spec, canvas, overlays: ov.value };
    await d.db.query(
      `INSERT INTO reel_renders (id, kind, spec, status, created_by) VALUES ($1, 'slideshow', $2::jsonb, 'pending', $3) ON CONFLICT DO NOTHING`,
      [id, JSON.stringify(spec), CANVAS_CREATOR]
    );
  }
  if (have.rows[0]?.status !== 'complete') {
    const r = await (d.render ?? renderReel)(d, id);
    if (r === 'failed') {
      const { rows } = await d.db.query('SELECT error FROM reel_renders WHERE id = $1', [id]);
      throw new JobError(`The picture could not be made at ${canvas.w}x${canvas.h}: ${rows[0]?.error ?? 'the render failed'}`);
    }
  }
  const done = await d.db.query('SELECT status, storage_key FROM reel_renders WHERE id = $1', [id]);
  if (done.rows[0]?.status !== 'complete') throw new JobError('The video is not ready'); // a repeat message can pick it up
  return { id, key: done.rows[0].storage_key ?? reelKey(id) };
}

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

export const slideshowCanvasJob: JobHandler = async (d: CanvasDeps, job) => {
  const got = await claim(d, job.variant_id);
  if (!isLoaded(got)) return got;
  const { variant, master, slot } = got;
  const id = variant.id as string;

  if (slot.kind !== 'video') return block(d, id, 'not_a_video_slot');
  if (master.audio_policy !== 'none') return block(d, id, 'audio_not_supported'); // a Reel at another size is silent: no music mixing
  if (canvasProblem(slot.size)) return block(d, id, 'canvas_not_supported');

  const ff = d.ffmpeg ?? runFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), 'creative-canvas-'));
  try {
    const made = await ensureCanvasRender(d, master, slot);
    const src = join(dir, 'canvas.mp4');
    const out = join(dir, 'out.mp4');
    const poster = join(dir, 'poster.jpg');
    const obj = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: made.key }));
    if ((obj.ContentLength ?? 0) > MAX_SOURCE_BYTES) throw new JobError('The video is too large to convert here');
    await pipeline(obj.Body as NodeJS.ReadableStream, createWriteStream(src));

    const profile = profileFor(slot.profile);
    await ff(encodeArgs({ src, out, profile, size: slot.size }));

    const bytes = (await stat(out)).size;
    const stderr = await ff(['-hide_banner', '-nostdin', '-i', out], true);
    const info = buildFileInfo({ stderr, bytes, head: await head(out, HEAD_BYTES), encodedCfr: true });
    const plan: CheckResult[] = planChecks(slot, { audio_policy: master.audio_policy }).filter((c) => c.id === 'audio_rights');
    const checks = [...plan, ...fileChecks({ slot, info, audio_policy: master.audio_policy })];
    const status = slotStatus(slot, checks);

    let hasPoster = true;
    try {
      await ff(posterArgs(out, poster, 1));
      await stat(poster);
    } catch (err) {
      hasPoster = false;
      console.error('creative canvas poster failed', { id, err: String(err) });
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
    console.error('creative canvas failed', { id, permanent: err instanceof JobError, err: String(err) });
    await fail(d, id, err instanceof JobError ? err.message : 'The video could not be made. Ask for the size again.');
    return 'failed';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The one dispatcher hook: a slideshow Reel on a non-9:16 video slot goes to slideshowCanvasJob, anything else to `next`. */
export const withSlideshowCanvas = (next: JobHandler): JobHandler => async (d, job) => ((await wantsSlideshowCanvas(d, job.variant_id)) ? slideshowCanvasJob(d, job) : next(d, job));
