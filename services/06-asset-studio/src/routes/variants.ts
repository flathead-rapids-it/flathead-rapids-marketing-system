import { Router } from 'express';
import type { Request, Response } from 'express';
import type { RekognitionClient } from '@aws-sdk/client-rekognition';
import type { S3Client } from '@aws-sdk/client-s3';
import { requireAuth } from '@frys/auth-middleware';
import { PRESETS, computeCrop, validateRect, type Box, type Preset } from '../crop.js';
import { detectFocus } from '../focus.js';
import { detectionCopy, loadSource, putJpeg, renderVariant } from '../render.js';

/** Seconds a variant link works. Meta fetches the image, so it must work without a login. */
export const VIEW_LINK_SECONDS = 900;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLATFORMS = new Set(['facebook', 'instagram', 'meta_feed', 'meta_story', 'instagram_feed', 'youtube_thumb', 'youtube_video', 'tiktok', 'google_display', 'email_header', 'print']);

export interface Db {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface Deps {
  db: Db;
  s3: S3Client;
  rekognition: RekognitionClient;
  bucket: string;
  /** Makes a signed GET link for one object. */
  sign: (bucket: string, key: string, expiresIn: number) => Promise<string>;
  auth: { tenantId: string; clientId: string };
}

const bad = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message });
const presetOf = (name: string): Preset => PRESETS.find((p) => p.name === name)!;

export function createVariantsRouter(d: Deps): Router {
  const router = Router();
  // Photos of children: only the marketing team (and admins) may see or change them.
  const team = requireAuth(d.auth, 'marketing_manager');

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio error', { path: req.path, err: String(err) });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not process the image');
    });

  // POST /assets/:id/variants/auto
  router.post('/assets/:id/variants/auto', team, wrap(async (req: any, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Asset not found');
    // ?reset=<preset> is "Reset to auto": that one preset is redone even when it is a manual crop.
    const reset = req.query.reset;
    if (reset !== undefined && !PRESETS.some((p) => p.name === reset)) return bad(res, 400, 'BAD_PRESET', 'Unknown preset to reset');
    const { rows } = await d.db.query("SELECT id, media_type, storage_key, mime_type FROM media_assets WHERE id = $1 AND status = 'active'", [id]);
    const asset = rows[0];
    if (!asset) return bad(res, 404, 'NOT_FOUND', 'Asset not found');
    if (asset.media_type !== 'photo') return bad(res, 422, 'NOT_AN_IMAGE', 'Only approved photos can be cropped');

    const src = await loadSource(d.s3, d.bucket, asset.storage_key);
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
      data.push(await save(old, id, preset, crop, 'auto', key, req.user.oid));
    }
    res.status(201).json({ data });
  }));

  // shortcut: select-then-write, no unique index. Two simultaneous runs for one asset could
  // leave a duplicate row. Upgrade to a unique (asset_id, preset) index if that happens.
  async function save(old: any | undefined, assetId: string, preset: Preset, crop: Box, source: 'auto' | 'manual', key: string, oid: string) {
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

  // GET /assets/:id/variants
  router.get('/assets/:id/variants', team, wrap(async (req, res) => {
    const id = req.params.id;
    const platform = req.query.platform;
    if (platform !== undefined && (typeof platform !== 'string' || !PLATFORMS.has(platform))) return bad(res, 400, 'BAD_REQUEST', 'Unknown platform');
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Asset not found');
    const { rows: found } = await d.db.query("SELECT id FROM media_assets WHERE id = $1 AND status = 'active'", [id]);
    if (!found[0]) return bad(res, 404, 'NOT_FOUND', 'Asset not found');
    const { rows } = platform
      ? await d.db.query('SELECT * FROM asset_variants WHERE asset_id = $1 AND platform = $2 ORDER BY created_at', [id, platform])
      : await d.db.query('SELECT * FROM asset_variants WHERE asset_id = $1 ORDER BY created_at', [id]);
    res.json({ data: rows });
  }));

  // PATCH /variants/:id — manual crop
  router.patch('/variants/:id', team, wrap(async (req: any, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    const b = req.body ?? {};
    const rect = { x: b.crop_x, y: b.crop_y, w: b.crop_w, h: b.crop_h };
    const { rows } = await d.db.query('SELECT * FROM asset_variants WHERE id = $1', [id]);
    const old = rows[0];
    if (!old) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    const { rows: assets } = await d.db.query("SELECT storage_key FROM media_assets WHERE id = $1 AND status = 'active'", [old.asset_id]);
    if (!assets[0]) return bad(res, 404, 'NOT_FOUND', 'Asset not found');

    const src = await loadSource(d.s3, d.bucket, assets[0].storage_key);
    const preset = presetOf(old.preset);
    const problem = validateRect(rect, src.width, src.height, preset.width, preset.height);
    if (problem) return bad(res, 400, 'BAD_REQUEST', problem);

    const key = `variants/${old.asset_id}/${preset.name}.jpg`;
    await putJpeg(d.s3, d.bucket, key, await renderVariant(src, rect, preset.width, preset.height));
    res.json(await save(old, old.asset_id, preset, rect, 'manual', key, req.user.oid));
  }));

  // GET /variants/:id/view-url
  router.get('/variants/:id/view-url', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    const { rows } = await d.db.query('SELECT * FROM asset_variants WHERE id = $1', [id]);
    const v = rows[0];
    if (!v) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    if (v.status !== 'complete') return bad(res, 409, 'NOT_COMPLETE', 'Variant is not complete');
    res.json({
      url: await d.sign(d.bucket, v.storage_key, VIEW_LINK_SECONDS),
      storage_key: v.storage_key,
      expires_in: VIEW_LINK_SECONDS,
      width: v.width,
      height: v.height,
      mime_type: 'image/jpeg',
    });
  }));

  return router;
}
