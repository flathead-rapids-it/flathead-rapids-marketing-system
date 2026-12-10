import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { publishApproved, discardFile } from '../publish.js';
import { viewUrl } from '../view-url.js';
import { thumbFor } from '../thumb.js';

const withPreview = async <T extends { storage_key?: string | null }>(row: T) => ({
  ...row,
  preview_url: await viewUrl(row.storage_key),
});

export const moderationRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /moderation/queue — list items pending manual review
moderationRouter.get('/queue', requireAuth(authConfig, 'marketing_manager'), async (_req, res) => {
  const { rows } = await db.query(
    `SELECT * FROM moderation_results
     WHERE status = 'manual_review'
     ORDER BY created_at ASC`
  );
  res.json({ data: await Promise.all(rows.map(withPreview)), total: rows.length });
});

// GET /moderation/queue/:id — get a single moderation result
moderationRouter.get('/queue/:id', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { rows } = await db.query('SELECT * FROM moderation_results WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Moderation result not found' });
  res.json(await withPreview(rows[0]));
});

// GET /moderation/queue/:id/thumb — a small JPEG of the photo as JSON {content_type, data (base64)}.
// A thumbnail is made from the original on request: a few tens of KB instead of the whole file.
// shortcut: made on every request, not stored. Store it at ingest if the queue gets long enough to matter.
moderationRouter.get('/queue/:id/thumb', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { rows } = await db.query('SELECT storage_key, mime_type FROM moderation_results WHERE id = $1', [req.params.id]);
  const row = rows[0];
  if (!row?.storage_key) return res.status(404).json({ code: 'NOT_FOUND', message: 'Moderation result not found' });
  if (!String(row.mime_type ?? '').toLowerCase().startsWith('image/')) {
    return res.status(415).json({ code: 'NO_THUMBNAIL', message: 'No thumbnail for this file type' });
  }
  try {
    const jpeg = await thumbFor(row.storage_key);
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ content_type: 'image/jpeg', data: jpeg.toString('base64') });
  } catch (err) {
    console.error('guard thumb failed', { id: req.params.id, err: String(err) });
    res.status(415).json({ code: 'NO_THUMBNAIL', message: 'Could not make a thumbnail for this file' });
  }
});

// POST /moderation/queue/:id/approve — approve a file in manual review
moderationRouter.post('/queue/:id/approve', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { note } = req.body ?? {};
  const { rows } = await db.query(
    `UPDATE moderation_results
     SET status = 'approved', reviewed_by = $1, review_note = $2, reviewed_at = NOW(), updated_at = NOW()
     WHERE id = $3 AND status = 'manual_review'
     RETURNING *`,
    [req.user.oid, note ?? null, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Moderation result not found or not in manual review' });
  // Tell the catalog, as the automatic path does. Without this the file is stuck in quarantine.
  await publishApproved(rows[0]);
  res.json(rows[0]);
});

// POST /moderation/queue/:id/reject — reject a file
moderationRouter.post('/queue/:id/reject', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { note } = req.body ?? {};
  if (!note) return res.status(400).json({ code: 'BAD_REQUEST', message: 'note required when rejecting' });

  const { rows } = await db.query(
    `UPDATE moderation_results
     SET status = 'rejected', reviewed_by = $1, review_note = $2, reviewed_at = NOW(), updated_at = NOW()
     WHERE id = $3 AND status = 'manual_review'
     RETURNING *`,
    [req.user.oid, note, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Moderation result not found or not in manual review' });
  await discardFile(rows[0].storage_key);
  res.json(rows[0]);
});

// GET /moderation/results/:fileId — look up moderation result by file ID
moderationRouter.get('/results/:fileId', requireAuth(authConfig), async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM moderation_results WHERE file_id = $1 ORDER BY created_at DESC LIMIT 1',
    [req.params.fileId]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'No moderation result for this file' });
  res.json(rows[0]);
});
