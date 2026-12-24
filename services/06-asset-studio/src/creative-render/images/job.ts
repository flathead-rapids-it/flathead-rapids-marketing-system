// Job 'image_variant': one image (or logo) file for one ad slot, from a photo master.
//   1 claim the row and check consent (fail closed)   2 find the photo (or the logo) in the Library
//   3 crop window around the focal box, resize, size-cap loop   4 measure the file we made, run the slot's rules
//   5 upload, write the row: valid, valid_unverified, invalid, or failed.
// Words are never drawn into the file: copy travels beside it. So the only safe-zone question here is whether the subject sits inside the zone.
import { PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { planChecks, slotStatus, type CheckResult, type SlotSpec } from '@frys/ad-specs';
import { fileChecks } from '../../creative-checks/index.js';
import { loadSource } from '../../render.js';
import { block, claim, fail, finish, isLoaded, JobError, variantKey, type JobHandler, type RenderDeps } from '../common.js';
import { encodeLogo, encodePhoto } from './encode.js';
import { focusPixels, plan } from './window.js';

/** A focal box that is cut by the window fails this check: the subject must stay in the picture. */
const KEPT_MIN = 0.98;

const ruleValue = (slot: SlotSpec, check: string, severity = 'error'): any => slot.rules.find((r) => r.check === check && r.severity === severity)?.value;

/** The smallest size a slot accepts, so the size-cap loop knows where to stop shrinking. */
function floorOf(slot: SlotSpec): { w: number; h: number } | undefined {
  const exact = ruleValue(slot, 'size_exact');
  if (exact) return { w: exact.w, h: exact.h };
  const min = ruleValue(slot, 'size_min');
  if (!min?.w) return undefined;
  return { w: min.w, h: min.h ?? Math.ceil((min.w * slot.ratio.h) / slot.ratio.w) };
}

export const imageVariantJob: JobHandler = async (d: RenderDeps, job) => {
  const got = await claim(d, job.variant_id);
  if (!isLoaded(got)) return got;
  const { variant, master, slot } = got;
  const id = variant.id as string;

  try {
    if (slot.kind !== 'image' && slot.kind !== 'logo') return await block(d, id, 'not_an_image_slot');
    const isLogo = slot.kind === 'logo';

    // The columns claim() does not load. The master row is checked again here, so a master edited a moment ago is not rendered stale.
    const { rows } = await d.db.query('SELECT focal, logo_asset_id FROM creative_masters WHERE id = $1', [master.id]);
    const extra = rows[0] ?? {};
    let assetId: string | null;
    if (isLogo) {
      assetId = extra.logo_asset_id ?? null;
      if (!assetId) return await block(d, id, 'logo_missing');
    } else {
      if (master.kind !== 'image' || master.source?.kind !== 'photo') return await block(d, id, 'source_not_supported'); // carousel and Reel masters are not images yet
      assetId = master.source.asset_id ?? null;
    }

    const found = await d.db.query("SELECT id, media_type, storage_key FROM media_assets WHERE id = $1 AND status = 'active'", [assetId]);
    const asset = found.rows[0];
    if (!asset) throw new JobError(isLogo ? 'The logo is not in the Library any more.' : 'The photo is not in the Library any more.');
    if (asset.media_type !== 'photo') throw new JobError(isLogo ? 'The logo must be a picture.' : 'The master must use a photo.');

    const src = await loadSource(d.s3, d.bucket, asset.storage_key);
    // A logo is fitted whole, never cropped, so it has no focal box.
    const focus = isLogo ? null : focusPixels(extra.focal, src.width, src.height);
    const p = isLogo ? plan(src.width, src.height, slot.size, null) : plan(src.width, src.height, slot.size, focus?.box ?? null);
    // A logo window is the whole picture, fitted into the square by the encoder.
    const crop = isLogo ? { x: 0, y: 0, w: src.width, h: src.height } : p.crop;
    const k = Math.min(1, Math.max(src.width, src.height) / Math.max(slot.size.w, slot.size.h)); // no enlarging
    const out = isLogo ? { w: Math.max(1, Math.round(slot.size.w * k)), h: Math.max(1, Math.round(slot.size.h * k)) } : p.out;

    const input = { src: src.data, crop, out, maxBytes: ruleValue(slot, 'bytes')?.max as number | undefined, floor: floorOf(slot) };
    const enc = isLogo ? await encodeLogo(input) : await encodePhoto(input);

    // Measure the file itself, not our plan for it.
    const meta = await sharp(enc.data).metadata();
    const info = { container: enc.ext, width: meta.width, height: meta.height, bytes: enc.data.length };
    const checks: CheckResult[] = [...fileChecks({ slot, info, audio_policy: master.audio_policy })];

    if (focus) {
      const ok = p.kept >= KEPT_MIN;
      // Faces and a hand-drawn box are a promise to the person; a guess from labels is only a hint.
      const strict = focus.source === 'faces' || focus.source === 'manual';
      checks.push({
        id: 'focus_kept' as CheckResult['id'], rule: null, level: strict ? 'error' : 'warn', ok, tag: 'house',
        message: ok ? 'the main subject is inside the crop' : `the crop cuts the main subject (${Math.round(p.kept * 100)}% kept). Move the focal box or pick another photo`,
        evidence: Math.round(p.kept * 100),
      });
      if (p.focusInOut) {
        for (const c of planChecks(slot, { overlays: [p.focusInOut] }).filter((c) => c.id === 'overlay_in_safe')) {
          checks.push({ ...c, message: c.ok ? `the main subject is inside the ${c.rule?.split(':')[1] ?? 'safe'} zone` : `the main subject reaches outside the ${c.rule?.split(':')[1] ?? 'safe'} zone, where the app's own buttons sit` });
        }
      }
    }
    const status = slotStatus(slot, checks);

    const key = variantKey(master.id, variant.media_version, slot.id, meta.width ?? out.w, meta.height ?? out.h, slot.spec_hash, enc.ext);
    await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: key, Body: enc.data, ContentLength: enc.data.length, ContentType: enc.ext === 'png' ? 'image/png' : 'image/jpeg' }));
    await d.db.query('UPDATE creative_variants SET crop = $2::jsonb WHERE id = $1', [id, JSON.stringify({ window: crop, kept: Number(p.kept.toFixed(3)), focal: focus ? { source: focus.source } : null, encode: enc.how, under_cap: enc.underCap })]);
    await finish(d, id, { status, profile: null, storage_key: key, poster_key: null, width: meta.width ?? null, height: meta.height ?? null, duration_ms: null, size_bytes: enc.data.length, checks });
    return 'done';
  } catch (err) {
    // The same rule as video: a bad input is recorded on the row, not rethrown. A missing database is the one exception, and it lives in claim() and finish().
    if (err instanceof JobError) {
      console.error('creative image failed', { id, permanent: true, err: err.message });
      await fail(d, id, err.message);
      return 'failed';
    }
    console.error('creative image failed', { id, err: String(err) });
    await fail(d, id, 'The image could not be made. Ask for the size again.');
    return 'failed';
  }
};
