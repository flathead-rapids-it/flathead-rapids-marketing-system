// Reel render job: reads a reel_renders row, makes the MP4 and poster with ffmpeg, stores them, updates the row.
// Output keys are fixed per render (reels/<id>.mp4, reels/<id>.jpg), so a repeat overwrites and never duplicates.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { validateRect } from './crop.js';
import { loadSource, renderVariant } from './render.js';
import { posterArgs, runFfmpeg, type Ffmpeg } from './playback.js';
import { checkBeatOutput, checkOutput, FPS, HEIGHT, WIDTH, MAX_SOURCE_BYTES, parseMediaInfo, slideshowArgs, slideshowTimeline, videoArgs, type Canvas, type SlideshowSpec, type VideoSpec } from './reel-args.js';
import { canvasProblem, layoutOverlays, mapFrames, mapMotion, photoKept, photoWindow, safeBoxPx, type Face } from './reel-canvas.js';
import type { Box } from './crop.js';
import { prepareOverlays } from './reel-overlays.js';
import { rampVideoArgs, videoFromPlan } from './reel-ramp.js';
import { beatSlideshowArgs, slideshowFromPlan } from './reel-timeline.js';
import { audioCopyKey, makePreview, reelPreviewKey } from './reel-preview.js';
import type { Deps } from './routes/variants.js';

export { audioCopyKey, reelPreviewKey };

export const reelKey = (id: string) => `reels/${id}.mp4`;
export const reelPosterKey = (id: string) => `reels/${id}.jpg`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A problem that a retry cannot fix (bad input, missing or too large source). The row becomes 'failed' and nothing is retried. */
export class PermanentError extends Error {}

export type ReelDeps = Pick<Deps, 'db' | 's3' | 'bucket'> & { ffmpeg?: Ffmpeg };

async function download(d: ReelDeps, key: string, to: string): Promise<void> {
  const got = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: key }));
  if ((got.ContentLength ?? 0) > MAX_SOURCE_BYTES) throw new PermanentError('The source file is too large to convert here');
  await pipeline(got.Body as NodeJS.ReadableStream, createWriteStream(to));
}

/** A logo is a Library image: read its bytes (size capped like any source). */
export async function loadLogo(d: ReelDeps, assetId: string): Promise<Buffer> {
  const { rows } = await d.db.query("SELECT media_type, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [assetId]);
  if (!rows[0] || rows[0].media_type !== 'photo') throw new PermanentError('A logo is no longer in the Library');
  if (Number(rows[0].size_bytes) > MAX_SOURCE_BYTES) throw new PermanentError('A logo is too large to use here');
  const got = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: rows[0].storage_key }));
  return Buffer.from(await got.Body!.transformToByteArray());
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

/** The last `frame=N` in ffmpeg's progress text, or null. */
export function countFrames(stderr: string): number | null {
  const all = [...stderr.matchAll(/frame=\s*(\d+)/g)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

/** Builds the ffmpeg arguments for the row after fetching its sources into `dir`. Returns the arguments and the expected length. */
async function prepare(d: ReelDeps, ff: Ffmpeg, row: any, dir: string, out: string): Promise<{ args: string[]; expectedMs: number; totalFrames?: number; canvas?: Canvas; kept?: number }> {
  if (row.kind === 'video') {
    const spec = row.spec as VideoSpec;
    const { rows } = await d.db.query("SELECT media_type, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [spec.asset_id]);
    const asset = rows[0];
    if (!asset || asset.media_type !== 'video') throw new PermanentError('The video is no longer in the Library');
    if (Number(asset.size_bytes) > MAX_SOURCE_BYTES) throw new PermanentError('The video is too large to convert here');
    const src = join(dir, 'source');
    await download(d, asset.storage_key, src);
    const info = parseMediaInfo(await ff(['-hide_banner', '-nostdin', '-i', src], true));
    if (!info.video || !info.width) throw new PermanentError('No video found in the file');
    if (info.durationMs !== null && spec.end_ms > info.durationMs) throw new PermanentError('The end time is past the end of the video');
    const ov = await prepareOverlays(spec.overlays, dir, (id) => loadLogo(d, id));
    const c = spec.crop;
    if (c.x + c.w > info.width || c.y + c.h > info.height) throw new PermanentError('The crop box is outside the video');
    if (spec.beat) {
      const v = videoFromPlan(spec.beat.plan, c, info.durationMs ?? undefined);
      if (!v.ok) throw new PermanentError(v.message);
      const opts = { beatMs: spec.beat.beat_ms, beatFrames: Math.round((spec.beat.beat_ms * FPS) / 1000) };
      return { args: rampVideoArgs(v.value, src, out, { ...opts, overlays: ov, look: spec.look }), expectedMs: Math.round((v.value.total_frames * 1000) / FPS), totalFrames: v.value.total_frames };
    }
    return { args: videoArgs(spec, info.audio !== null, src, out, ov), expectedMs: spec.end_ms - spec.start_ms };
  }
  const spec = row.spec as SlideshowSpec;
  if (spec.canvas) return prepareCanvas(d, spec, dir, out);
  const files = new Map<string, string>(); // variant id -> local file
  for (const p of spec.photos) {
    if (files.has(p.variant_id)) continue;
    const { rows } = await d.db.query('SELECT asset_id, preset, status, storage_key FROM asset_variants WHERE id = $1', [p.variant_id]);
    const v = rows[0];
    if (!v || v.preset !== 'story' || v.status !== 'complete') throw new PermanentError('A photo is missing its 1080x1920 post image');
    const { rows: a } = await d.db.query("SELECT id, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [v.asset_id]);
    if (!a[0]) throw new PermanentError('A photo is no longer in the Library');
    const to = join(dir, `photo-${files.size}.jpg`);
    const crop = spec.crops?.[p.variant_id];
    if (crop) {
      // A Reel-only crop: cut it from the original, the same way a manual Library crop is made.
      if (Number(a[0].size_bytes) > MAX_SOURCE_BYTES) throw new PermanentError('A photo is too large to crop here');
      const src = await loadSource(d.s3, d.bucket, a[0].storage_key);
      const problem = validateRect(crop, src.width, src.height, WIDTH, HEIGHT);
      if (problem) throw new PermanentError(`Crop for a photo is not usable: ${problem}`);
      await writeFile(to, await renderVariant(src, crop, WIDTH, HEIGHT));
    } else {
      await download(d, v.storage_key, to);
    }
    files.set(p.variant_id, to);
  }
  const ov = await prepareOverlays(spec.overlays, dir, (id) => loadLogo(d, id));
  if (spec.beat) {
    const s = slideshowFromPlan(spec.beat.plan);
    if (!s.ok) throw new PermanentError(s.message);
    const opts = { beatFrames: Math.round((spec.beat.beat_ms * FPS) / 1000), overlays: ov, look: spec.look, looks: spec.looks };
    return { args: beatSlideshowArgs(s.value, s.value.clips.map((c) => files.get(c.variant_id)!), out, opts), expectedMs: Math.round((s.value.total_frames * 1000) / FPS), totalFrames: s.value.total_frames };
  }
  const tl = slideshowTimeline(spec.photos.map((p) => p.ms), spec.fade_ms);
  return { args: slideshowArgs(spec, spec.photos.map((p) => files.get(p.variant_id)!), out, ov), expectedMs: Math.round((tl.totalFrames * 1000) / 30) };
}

/** Face boxes of a photo (fractions of the upright picture), from the face scan. A bad row is skipped. */
async function faceBoxes(d: ReelDeps, assetId: string): Promise<Face[]> {
  const { rows } = await d.db.query("SELECT bbox FROM face_detections WHERE asset_id = $1 AND (review_state IS NULL OR review_state = 'confirmed')", [assetId]);
  return rows.map((r: any) => r.bbox).filter((b: any) => b && [b.left, b.top, b.width, b.height].every((n: unknown) => typeof n === 'number' && Number.isFinite(n)));
}

/**
 * A slideshow at another size (creative variants, tier B). Each photo is cut from its ORIGINAL at the canvas shape, on its own focus
 * (faces inside the 9:16 window the framing was made on, else that window), so nothing is cropped out of the finished 9:16 file.
 * Zoom and pan points move into the new window, overlays are laid out inside the canvas safe box, and the file has a silent track like any Reel.
 */
async function prepareCanvas(d: ReelDeps, spec: SlideshowSpec, dir: string, out: string): Promise<{ args: string[]; expectedMs: number; totalFrames?: number; canvas: Canvas; kept: number }> {
  const canvas = spec.canvas!;
  const bad = canvasProblem(canvas);
  if (bad) throw new PermanentError(bad);
  const size: Canvas = { w: canvas.w, h: canvas.h };
  const files = new Map<string, string>();
  let kept = 1;
  const frames = new Map<string, { story: Box; win: Box }>(); // variant id -> the 9:16 window and the new window, in original pixels
  for (const p of spec.photos) {
    if (files.has(p.variant_id)) continue;
    const { rows } = await d.db.query('SELECT asset_id, preset, status, crop_x, crop_y, crop_w, crop_h FROM asset_variants WHERE id = $1', [p.variant_id]);
    const v = rows[0];
    if (!v || v.preset !== 'story' || v.status !== 'complete') throw new PermanentError('A photo is missing its 1080x1920 post image');
    const { rows: a } = await d.db.query("SELECT id, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [v.asset_id]);
    if (!a[0]) throw new PermanentError('A photo is no longer in the Library');
    if (Number(a[0].size_bytes) > MAX_SOURCE_BYTES) throw new PermanentError('A photo is too large to resize here');
    const src = await loadSource(d.s3, d.bucket, a[0].storage_key);
    const story: Box = spec.crops?.[p.variant_id] ?? { x: Number(v.crop_x), y: Number(v.crop_y), w: Number(v.crop_w), h: Number(v.crop_h) };
    const problem = validateRect(story, src.width, src.height, WIDTH, HEIGHT);
    if (problem) throw new PermanentError(`The framing of a photo is not usable: ${problem}`);
    const faces = await faceBoxes(d, v.asset_id);
    const win = photoWindow(src.width, src.height, size, story, faces);
    kept = Math.min(kept, photoKept(src.width, src.height, story, win, faces)); // H4: the worst photo decides
    const to = join(dir, `photo-${files.size}.jpg`);
    await writeFile(to, await renderVariant(src, win, size.w, size.h));
    files.set(p.variant_id, to);
    frames.set(p.variant_id, { story, win });
  }
  const placed: SlideshowSpec = {
    ...spec,
    frames: spec.frames ? Object.fromEntries(Object.entries(spec.frames).map(([id, m]) => [id, frames.has(id) ? mapFrames(m, frames.get(id)!.story, frames.get(id)!.win) : m])) : undefined,
  };
  const ov = await prepareOverlays(layoutOverlays(spec.overlays, canvas), dir, (id) => loadLogo(d, id), size, safeBoxPx(canvas));
  if (spec.beat) {
    const s = slideshowFromPlan(spec.beat.plan);
    if (!s.ok) throw new PermanentError(s.message);
    const clips = s.value.clips.map((c) => { const f = frames.get(c.variant_id); return f ? { ...c, motion: mapMotion(c.motion, f.story, f.win) } : c; });
    const opts = { beatFrames: Math.round((spec.beat.beat_ms * FPS) / 1000), overlays: ov, look: spec.look, looks: spec.looks, canvas: size };
    return { args: beatSlideshowArgs({ ...s.value, clips }, clips.map((c) => files.get(c.variant_id)!), out, opts), expectedMs: Math.round((s.value.total_frames * 1000) / FPS), totalFrames: s.value.total_frames, canvas: size, kept };
  }
  const tl = slideshowTimeline(spec.photos.map((p) => p.ms), spec.fade_ms);
  return { args: slideshowArgs(placed, spec.photos.map((p) => files.get(p.variant_id)!), out, ov, size), expectedMs: Math.round((tl.totalFrames * 1000) / FPS), canvas: size, kept };
}

/**
 * Renders one reel. Safe to repeat: a finished render is skipped. Returns what happened.
 * A permanent problem marks the row 'failed' and returns (no retry). Any other error marks it 'failed' and throws,
 * so EventBridge retries (the row goes back to 'processing') and then the dead-letter queue.
 */
export async function renderReel(d: ReelDeps, id: string): Promise<'complete' | 'skipped' | 'failed'> {
  if (!UUID.test(id)) {
    console.error('reel render: bad id');
    return 'skipped';
  }
  const { rows } = await d.db.query('SELECT * FROM reel_renders WHERE id = $1', [id]);
  const row = rows[0];
  if (!row) {
    console.error('reel render: no such row', { id });
    return 'skipped';
  }
  if (row.status === 'complete') return 'skipped';
  await d.db.query("UPDATE reel_renders SET status = 'processing', error = NULL, updated_at = NOW() WHERE id = $1", [id]);

  const ff = d.ffmpeg ?? runFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), 'reel-'));
  try {
    const out = join(dir, 'out.mp4');
    const poster = join(dir, 'poster.jpg');
    const { args, expectedMs, totalFrames, canvas, kept } = await prepare(d, ff, row, dir, out);
    await ff(args);

    const info = parseMediaInfo(await ff(['-hide_banner', '-nostdin', '-i', out], true));
    const size = (await stat(out)).size;
    // A beat render must have exactly the planned number of frames. The layer has no ffprobe, so ffmpeg decodes the file and prints frame=N.
    // Stream copy is not used: ffmpeg 7.0.2 prints no frame= for it.
    let problems: string[];
    let note = '';
    if (totalFrames === undefined) {
      problems = checkOutput(info, expectedMs, size, await head(out, 65536), canvas);
    } else {
      const report = await ff(['-hide_banner', '-nostdin', '-i', out, '-map', '0:v:0', '-f', 'null', '-'], true);
      const frames = countFrames(report);
      if (frames === null) {
        note = ` (frame count unreadable, ffmpeg said: ${report.slice(-600)})`;
        // The other checks (length, codec, size, header) still apply. If they pass, accept with a warning.
        problems = checkBeatOutput({ ...info, frames: totalFrames }, totalFrames, size, await head(out, 65536), canvas);
        if (!problems.length) console.warn('reel render: frame count unreadable, other checks passed, accepted', { id, tail: report.slice(-600) });
      } else {
        problems = checkBeatOutput({ ...info, frames }, totalFrames, size, await head(out, 65536), canvas);
      }
    }
    if (problems.length) throw new PermanentError(`The finished file failed its checks: ${problems.join('; ')}${note}`);

    // A poster is nice to have: a failure there must not lose the video.
    let hasPoster = true;
    try {
      await ff(posterArgs(out, poster, 1));
      await stat(poster);
    } catch (err) {
      hasPoster = false;
      console.error('reel poster failed', { id, err: String(err) });
    }
    // Poster first, video second, row last: the row says 'complete' only when both files are in place.
    if (hasPoster) {
      await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: reelPosterKey(id), Body: await readFile(poster), ContentType: 'image/jpeg' }));
    }
    await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: reelKey(id), Body: createReadStream(out), ContentLength: size, ContentType: 'video/mp4' }));
    // A canvas render records how much of the people its crops kept, before the row says 'complete' (creative-canvas reads it: H4).
    if (kept !== undefined) await d.db.query("UPDATE reel_renders SET spec = spec || $2::jsonb WHERE id = $1", [id, JSON.stringify({ canvas_report: { kept: Number(kept.toFixed(3)) } })]);
    await d.db.query(
      `UPDATE reel_renders SET status = 'complete', storage_key = $2, poster_key = $3, width = $4, height = $5, duration_ms = $6, size_bytes = $7, error = NULL, updated_at = NOW() WHERE id = $1`,
      [id, reelKey(id), hasPoster ? reelPosterKey(id) : null, info.width, info.height, info.durationMs, size]
    );
    // The preview with music is extra: it must never lose or fail a finished Reel.
    try {
      await makePreview({ ...d, ffmpeg: ff }, row.audio_id ?? null, out, dir, id, { durationMs: expectedMs, offsetMs: row.spec?.beat?.plan?.audio?.offset_ms ?? 0 });
    } catch (err) {
      console.error('reel preview failed', { id, err: String(err) });
    }
    return 'complete';
  } catch (err) {
    const permanent = err instanceof PermanentError;
    console.error('reel render failed', { id, permanent, err: String(err) });
    // The stored text is shown to the manager: our own sentences only, never raw ffmpeg output.
    await d.db.query("UPDATE reel_renders SET status = 'failed', error = $2, updated_at = NOW() WHERE id = $1", [id, permanent ? err.message : 'The render failed and will be tried again']);
    if (permanent) return 'failed';
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface ReelEvent {
  'detail-type'?: string;
  detail?: { render_id?: string; preview?: boolean };
}

/**
 * Makes only the preview with music for a finished Reel (a Reel made before its track was stored, or a rebuild).
 * The final file is read, never written. Returns 'no_audio' when there is no track copy to use.
 */
export async function renderPreview(d: ReelDeps, id: string): Promise<'made' | 'no_audio' | 'skipped'> {
  if (!UUID.test(id)) return 'skipped';
  const { rows } = await d.db.query('SELECT * FROM reel_renders WHERE id = $1', [id]);
  const row = rows[0];
  if (!row || row.status !== 'complete' || !row.audio_id || !row.storage_key) return 'skipped';
  const dir = await mkdtemp(join(tmpdir(), 'reel-prev-'));
  try {
    const video = join(dir, 'final.mp4');
    await download(d, row.storage_key, video);
    const ff = d.ffmpeg ?? runFfmpeg;
    return await makePreview({ ...d, ffmpeg: ff }, row.audio_id, video, dir, id, { durationMs: row.duration_ms, offsetMs: row.spec?.beat?.plan?.audio?.offset_ms ?? 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** EventBridge entry for 'studio.reel.requested'. */
export async function handleReelRequested(d: ReelDeps, event: ReelEvent): Promise<'complete' | 'skipped' | 'failed' | 'made' | 'no_audio'> {
  if (event['detail-type'] !== 'studio.reel.requested' || !event.detail?.render_id) {
    console.error('reel render: unexpected event', { type: event['detail-type'] });
    return 'skipped';
  }
  if (event.detail.preview) return renderPreview(d, event.detail.render_id);
  return renderReel(d, event.detail.render_id);
}

/**
 * Delete forever: remove every reel made from the purged asset (a video, or a photo through its post images), files and rows.
 * Safe to repeat. `ids` are the asset id and its variant ids (UUIDs, checked here). A throw means "retry".
 */
export async function purgeReelsFor(d: Pick<ReelDeps, 'db' | 'bucket'> & { s3: Pick<S3Client, 'send'> }, ids: string[]): Promise<number> {
  let n = 0;
  const seen = new Set<string>();
  for (const id of ids.filter((x) => UUID.test(x))) {
    // spec is JSON text; the ids are UUIDs, so the match cannot hit anything else.
    const { rows } = await d.db.query('SELECT id, audio_id FROM reel_renders WHERE spec::text LIKE $1', [`%${id}%`]);
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      // Files first, row after: if a delete fails the row still says what is left, and a retry finishes it.
      await deleteReelFiles(d, r.id, r.audio_id ?? null);
      await d.db.query('DELETE FROM reel_renders WHERE id = $1', [r.id]);
      n++;
    }
  }
  return n;
}

/**
 * Deletes a Reel's files: video, poster, preview, and its track copy when no other Reel uses that track.
 * Call before deleting the row (the row's own audio_id is then still there, so it is excluded by id). A throw means "retry".
 */
export async function deleteReelFiles(d: Pick<ReelDeps, 'db' | 'bucket'> & { s3: Pick<S3Client, 'send'> }, id: string, audioId: string | null): Promise<void> {
  for (const Key of [reelKey(id), reelPosterKey(id), reelPreviewKey(id)]) await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key }));
  if (!audioId) return;
  const { rows } = await d.db.query('SELECT 1 FROM reel_renders WHERE audio_id = $1 AND id <> $2 LIMIT 1', [audioId, id]);
  if (!rows.length) await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: audioCopyKey(audioId) }));
}
