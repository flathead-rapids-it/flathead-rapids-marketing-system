// EventBridge entry: when Media Catalog adds a photo, make its post images.
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { PRESETS } from './crop.js';
import { autoCrop } from './auto.js';
import { thumbKey } from './thumbs.js';
import { playbackKey, posterKey } from './playback.js';
import { purgeReelsFor } from './reel-render.js';
import { removeAssetFaces } from './faces.js';
import { requestScan, type Sender } from './face-queue.js';
import { tryFeaturePhoto } from './picker-features.js';
import { tryDedupePhoto } from './dup.js';
import type { Deps } from './routes/variants.js';

export const SYSTEM_USER = 'system:auto-crop';

export interface CatalogEvent {
  'detail-type'?: string;
  detail?: { asset_id?: string; media_type?: string };
}

/**
 * Never throws for a bad or skipped event. A throw means "retry" (EventBridge retries, then the DLQ),
 * so it is kept for real failures only. This runs after the catalog step, so it cannot undo it.
 */
export async function handleCatalogCreated(d: Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'> & { sqs?: Sender }, event: CatalogEvent): Promise<'made' | 'skipped'> {
  const assetId = event.detail?.asset_id;
  if (event['detail-type'] !== 'catalog.asset.created' || !assetId) {
    console.error('studio auto-crop: unexpected event', { type: event['detail-type'] });
    return 'skipped';
  }
  if (event.detail?.media_type !== 'photo') return 'skipped'; // video and documents: no crops

  const { rows } = await d.db.query("SELECT id, media_type, storage_key FROM media_assets WHERE id = $1 AND status = 'active'", [assetId]);
  const asset = rows[0];
  if (!asset || asset.media_type !== 'photo') return 'skipped';

  // Picker features (size, sharpness, light, colour, hash). Same rule: never throws, never stops the post images below.
  await tryFeaturePhoto(d, asset);
  // Same picture at another size or quality? Hides the worse copy (never deletes). Same rule: never throws.
  await tryDedupePhoto(d, asset.id);
  // Face IDs, AFTER the dedupe so a hidden copy is not scanned. Queued (or a capped inline scan): never stops the post images below.
  await requestScan(d, asset);

  // A repeat of the same event finds every post image already there and does nothing.
  const { rows: have } = await d.db.query('SELECT preset FROM asset_variants WHERE asset_id = $1', [assetId]);
  if (PRESETS.every((p) => have.some((v) => v.preset === p.name))) return 'skipped';

  try {
    await autoCrop(d, asset, SYSTEM_USER);
    return 'made';
  } catch (err) {
    console.error('studio auto-crop failed', { assetId, err: String(err) });
    throw err; // let EventBridge retry, then the dead-letter queue
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Delete forever: remove every post image of the asset (auto and manual crops) and its rows.
 * Safe to repeat. It acts only when the catalog row is hidden AND marked purged, so a stray
 * event cannot wipe the crops of a live photo. A throw means "retry".
 */
export async function handleCatalogPurged(d: Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'>, event: CatalogEvent): Promise<'purged' | 'skipped'> {
  const assetId = event.detail?.asset_id;
  if (event['detail-type'] !== 'catalog.asset.purged' || !assetId || !UUID_RE.test(assetId)) {
    console.error('studio purge: unexpected event', { type: event['detail-type'] });
    return 'skipped';
  }
  const { rows: asset } = await d.db.query("SELECT id FROM media_assets WHERE id = $1 AND status = 'deleted' AND metadata->>'purged_at' IS NOT NULL", [assetId]);
  if (!asset[0]) {
    console.error('studio purge: asset is not marked purged, nothing deleted', { assetId });
    return 'skipped';
  }
  const { rows: variants } = await d.db.query('SELECT id, storage_key FROM asset_variants WHERE asset_id = $1', [assetId]);
  // Files first, rows after: if a file delete fails the rows still say what is left, and a retry finishes it.
  for (const v of variants) {
    if (typeof v.storage_key === 'string' && v.storage_key.startsWith(`variants/${assetId}/`)) {
      await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: v.storage_key }));
    }
  }
  // Reels made from this video or these photos go too (their files and rows).
  await purgeReelsFor(d, [assetId, ...variants.map((v) => v.id)]);
  await d.db.query('DELETE FROM asset_variants WHERE asset_id = $1', [assetId]);
  // The thumbnail has a fixed key, so it goes even if its row is missing. Row after file, as above.
  await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: thumbKey(assetId) }));
  await d.db.query('DELETE FROM asset_thumbs WHERE asset_id = $1', [assetId]);
  // Same for a video's playback copy and poster (fixed keys; deleting a missing key is not an error).
  await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: playbackKey(assetId) }));
  await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: posterKey(assetId) }));
  await d.db.query('DELETE FROM asset_playback WHERE asset_id = $1', [assetId]);
  // Faces: out of Rekognition, then rows and the crop of any face left in no photo. Kids' faces must not outlive their photo.
  await removeAssetFaces(d, assetId);
  await d.db.query('DELETE FROM face_scans WHERE asset_id = $1', [assetId]);
  await d.db.query('DELETE FROM face_vectors WHERE asset_id = $1', [assetId]);
  await d.db.query('DELETE FROM asset_picker_features WHERE asset_id = $1', [assetId]);
  return 'purged';
}
