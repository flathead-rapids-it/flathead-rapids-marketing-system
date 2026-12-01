// EventBridge entry: when Media Catalog adds a photo, make its post images.
import { PRESETS } from './crop.js';
import { autoCrop } from './auto.js';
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
export async function handleCatalogCreated(d: Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'>, event: CatalogEvent): Promise<'made' | 'skipped'> {
  const assetId = event.detail?.asset_id;
  if (event['detail-type'] !== 'catalog.asset.created' || !assetId) {
    console.error('studio auto-crop: unexpected event', { type: event['detail-type'] });
    return 'skipped';
  }
  if (event.detail?.media_type !== 'photo') return 'skipped'; // video and documents: no crops

  const { rows } = await d.db.query("SELECT id, media_type, storage_key FROM media_assets WHERE id = $1 AND status = 'active'", [assetId]);
  const asset = rows[0];
  if (!asset || asset.media_type !== 'photo') return 'skipped';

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
