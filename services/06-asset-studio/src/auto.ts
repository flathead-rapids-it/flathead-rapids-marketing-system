// The auto-crop work, shared by the HTTP route and the EventBridge handler.
import { PRESETS, computeCrop, type Box, type Preset } from './crop.js';
import { detectFocus } from './focus.js';
import { detectionCopy, loadSource, putJpeg, renderVariant } from './render.js';
import { tryMakeThumb } from './thumbs.js';
import type { Deps } from './routes/variants.js';

type AutoDeps = Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'>;

// shortcut: select-then-write, no unique index. Two simultaneous runs for one asset could
// leave a duplicate row. Upgrade to a unique (asset_id, preset) index if that happens.
export async function save(d: AutoDeps, old: any | undefined, assetId: string, preset: Preset, crop: Box, source: 'auto' | 'manual', key: string, oid: string) {
  const vals = [preset.width, preset.height, crop.x, crop.y, crop.w, crop.h, source, key];
  if (old) {
    const { rows } = await d.db.query(
      `UPDATE asset_variants SET width = $1, height = $2, crop_x = $3, crop_y = $4, crop_w = $5, crop_h = $6,
         focus_source = $7, storage_key = $8, status = 'complete', updated_at = NOW() WHERE id = $9 RETURNING *`,
      [...vals, old.id]
    );
    return rows[0];
  }
  const { rows } = await d.db.query(
    `INSERT INTO asset_variants (asset_id, platform, preset, width, height, crop_x, crop_y, crop_w, crop_h, focus_source, storage_key, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'complete', $12) RETURNING *`,
    [assetId, preset.platform, preset.name, ...vals, oid]
  );
  return rows[0];
}

/** Makes every preset for one photo. A manual crop is kept unless it is the preset named in `reset`. */
export async function autoCrop(d: AutoDeps, asset: { id: string; storage_key: string }, oid: string, reset?: string): Promise<unknown[]> {
  const id = asset.id;
  const src = await loadSource(d.s3, d.bucket, asset.storage_key);
  // Library thumbnail from the same bytes. Never fails the post images.
  await tryMakeThumb(d, id, src.data);
  const focus = await detectFocus(d.rekognition, await detectionCopy(src), src.width, src.height);

  const { rows: existing } = await d.db.query('SELECT * FROM asset_variants WHERE asset_id = $1', [id]);
  const data: unknown[] = [];
  for (const preset of PRESETS) {
    const old = existing.find((v) => v.preset === preset.name);
    // A hand-made crop is the manager's choice. Regenerating must not undo it, unless asked to reset it.
    if (old?.focus_source === 'manual' && preset.name !== reset) {
      data.push(old);
      continue;
    }
    const crop = computeCrop(src.width, src.height, preset.width, preset.height, focus?.box ?? null);
    const key = `variants/${id}/${preset.name}.jpg`;
    await putJpeg(d.s3, d.bucket, key, await renderVariant(src, crop, preset.width, preset.height));
    data.push(await save(d, old, id, preset, crop, 'auto', key, oid));
  }
  return data;
}
