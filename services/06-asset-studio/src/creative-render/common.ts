// Shared by every creative render job (video now, images in V2): the deps, how a job claims and finishes a variant row,
// and the consent gate. Pure SQL helpers, no ffmpeg and no S3 here.
import { createReadStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { getSlot, slotStatus, type CheckResult, type FileInfo, type SlotSpec } from '@frys/ad-specs';
import { BLOCKED_CONSENT } from '../creatives/master.js';
import { posterArgs, type Ffmpeg } from '../playback.js';
import type { Deps } from '../routes/variants.js';
import { gateStatus } from './focus.js';

export type RenderDeps = Pick<Deps, 'db' | 's3' | 'bucket'> & { ffmpeg?: Ffmpeg };

/** What a job did. 'failed' and 'blocked' are recorded on the row; the message is not retried. */
export type JobResult = 'done' | 'skipped' | 'blocked' | 'failed';

/** One entry of the dispatch table. It must record its own result on the variant row and must not throw for a bad input. */
export type JobHandler = (d: RenderDeps, job: { variant_id: string }) => Promise<JobResult>;

/** A problem a retry cannot fix. The row becomes 'failed' with this sentence (our own words, never raw ffmpeg text). */
export class JobError extends Error {}

/** A rendering that has not finished after this long is taken as dead, and a repeat message may claim it again. */
export const STALE_RENDERING_MINUTES = 20;

export const VARIANT_COLS = 'id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, blocked_reason, stale_reason, profile, storage_key';
export const MASTER_COLS = 'id, kind, media_version, source, audio_policy, audio_asset_id, consent_state, copy, overlays, focal, logo_asset_id';

/** Bytes read from the front of a file for the box walk. moov is first (+faststart); the P0 spike's was 13 KB. */
export const HEAD_BYTES = 2 * 1024 * 1024;

/** The first `n` bytes of a file. */
export async function head(path: string, n: number = HEAD_BYTES): Promise<Buffer> {
  const f = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await f.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

export interface Loaded {
  variant: any;
  master: any;
  slot: SlotSpec;
}

/**
 * Claims the variant for rendering and loads what the job needs. Returns a JobResult when there is nothing to render:
 *  skipped  the row is gone, stale, already finished, or another run holds it.
 *  blocked  consent is not 'clear' (fail closed; checked here again, at render time, not only when the row was made).
 *  failed   the slot or its rules no longer exist.
 */
export async function claim(d: RenderDeps, variantId: string): Promise<Loaded | JobResult> {
  const { rows } = await d.db.query(`SELECT ${VARIANT_COLS} FROM creative_variants WHERE id = $1`, [variantId]);
  const variant = rows[0];
  if (!variant || variant.stale_reason) return 'skipped';
  if (!['pending', 'rendering'].includes(variant.status)) return 'skipped';

  const { rows: m } = await d.db.query(`SELECT ${MASTER_COLS} FROM creative_masters WHERE id = $1`, [variant.master_id]);
  const master = m[0];
  if (!master || Number(master.media_version) !== Number(variant.media_version)) return 'skipped'; // the pixels changed: this row is stale

  if (master.consent_state !== 'clear') {
    const reason = master.consent_state === 'blocked' ? BLOCKED_CONSENT.blocked : BLOCKED_CONSENT.unknown;
    await d.db.query(`UPDATE creative_variants SET status = 'blocked', blocked_reason = $2, updated_at = NOW() WHERE id = $1`, [variantId, reason]);
    return 'blocked';
  }

  const slot = getSlot(variant.slot_id);
  if (!slot || slot.spec_hash !== variant.spec_hash) {
    await fail(d, variantId, 'The ad rules for this size changed. Ask for the size again.');
    return 'failed';
  }

  // The claim: only one run takes a pending row (or a rendering row nobody finished).
  const got = await d.db.query(
    `UPDATE creative_variants SET status = 'rendering', error = NULL, updated_at = NOW()
     WHERE id = $1 AND (status = 'pending' OR (status = 'rendering' AND updated_at < NOW() - INTERVAL '${STALE_RENDERING_MINUTES} minutes')) RETURNING id`,
    [variantId]
  );
  if (!got.rows.length) return 'skipped';
  return { variant, master, slot };
}

export const isLoaded = (x: Loaded | JobResult): x is Loaded => typeof x === 'object';

/** Marks the row 'blocked' with a reason a person can act on (e.g. 'needs_reframe'). */
export async function block(d: RenderDeps, variantId: string, reason: string): Promise<'blocked'> {
  await d.db.query(`UPDATE creative_variants SET status = 'blocked', blocked_reason = $2, updated_at = NOW() WHERE id = $1`, [variantId, reason]);
  return 'blocked';
}

export async function fail(d: RenderDeps, variantId: string, message: string): Promise<void> {
  await d.db.query(`UPDATE creative_variants SET status = 'failed', error = $2, updated_at = NOW() WHERE id = $1`, [variantId, message]);
}

export interface Finished {
  status: string;
  profile: string | null;
  storage_key: string;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  size_bytes: number;
  checks: unknown[];
}

/**
 * Writes the result of a good render. `status` is what slotStatus() said (valid, valid_unverified, invalid, ...).
 * The row is written only while it is still current AND the master's consent is still 'clear' (H2): a consent flip or a media edit
 * while ffmpeg ran leaves the row as the route set it (blocked or stale). Returns false when nothing was written.
 */
export async function finish(d: RenderDeps, variantId: string, f: Finished): Promise<boolean> {
  const r = await d.db.query(
    `UPDATE creative_variants SET status = $2, blocked_reason = NULL, render_tier = 'derive', profile = $3, storage_key = $4, poster_key = $5,
       width = $6, height = $7, duration_ms = $8, size_bytes = $9, checks = $10::jsonb, error = NULL, updated_at = NOW()
     WHERE id = $1 AND stale_reason IS NULL
       AND EXISTS (SELECT 1 FROM creative_masters m WHERE m.id = creative_variants.master_id AND m.consent_state = 'clear')
     RETURNING id`,
    [variantId, f.status, f.profile, f.storage_key, f.poster_key, f.width, f.height, f.duration_ms, f.size_bytes, JSON.stringify(f.checks)]
  );
  return r.rows.length > 0;
}

export interface Publish {
  variant: any;
  master: any;
  slot: SlotSpec;
  ff: Ffmpeg;
  /** The finished file and a path for its poster. */
  out: string;
  poster: string;
  info: FileInfo;
  checks: CheckResult[];
  profile: string;
  /** For the log line when the poster fails. */
  label: string;
}

/**
 * The one upload tail of every video job: status from the checks, poster (nice to have), poster put, video put, row last.
 * The row names a file only when it is in place, and finish() decides whether the row may take it (H2).
 */
export async function publishVariant(d: RenderDeps, p: Publish): Promise<JobResult> {
  const { variant, master, slot, info, checks } = p;
  const id = variant.id as string;
  const status = gateStatus(slotStatus(slot, checks), checks);
  const bytes = (await stat(p.out)).size;
  let hasPoster = true;
  try {
    await p.ff(posterArgs(p.out, p.poster, 1));
    await stat(p.poster);
  } catch (err) {
    hasPoster = false; // a poster is nice to have; it must not lose the video
    console.error(`${p.label} poster failed`, { id, err: String(err) });
  }
  const w = info.width ?? slot.size.w;
  const h = info.height ?? slot.size.h;
  const key = variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'mp4');
  const posterKey = hasPoster ? variantKey(master.id, variant.media_version, slot.id, w, h, slot.spec_hash, 'jpg') : null;
  if (posterKey) await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: posterKey, Body: await readFile(p.poster), ContentType: 'image/jpeg' }));
  await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: key, Body: createReadStream(p.out), ContentLength: bytes, ContentType: 'video/mp4' }));
  const written = await finish(d, id, {
    status, profile: p.profile, storage_key: key, poster_key: posterKey, width: info.width ?? null, height: info.height ?? null,
    duration_ms: info.durationMs ?? null, size_bytes: bytes, checks,
  });
  return written ? 'done' : 'skipped';
}

/** Where a variant file goes. Never overwritten: a new media_version or rule set is a new path. */
export const variantKey = (masterId: string, mediaVersion: number, slotId: string, w: number, h: number, specHash: string, ext: 'mp4' | 'jpg' | 'png') =>
  `creatives/${masterId}/v${mediaVersion}/${slotId}-${w}x${h}-${specHash.slice(0, 8)}.${ext}`;
