import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { deleteFace, lastMerge, mergeFaces, splitFace, undoMerge, type Failure, type FaceDeps } from '../faces.js';
import { requestManualScan } from '../face-scan-request.js';
import type { Deps } from './variants.js';

/** Seconds a face picture link works. Short: these are photos of children. */
export const FACE_LINK_SECONDS = 900;
/** Most faces one list call returns. shortcut: no paging; at club size (hundreds of faces) one page is enough. Add a cursor past ~500. */
export const FACE_LIST_LIMIT = 500;
/** Photos of one face a page. A group can hold thousands; the answer must stay small (review M1). */
export const PHOTO_PAGE = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message });
const isFailure = (r: object): r is Failure => 'error' in r;
const failed = (res: Response, f: Failure) => bad(res, f.error === 'NOT_FOUND' ? 404 : 409, f.error, f.message);

/**
 * Face IDs. Only the marketing team (and admins) may see or delete them.
 *   GET    /faces              every face, with its photo count and a picture link
 *   GET    /faces/:id          one face and the photos it is in
 *   GET    /assets/:id/faces   the faces in one photo, and the scan status
 *   POST   /assets/:id/faces/scan  queue one scan of this photo ({rescan, confirm_named})
 *   DELETE /faces/:id          remove the face everywhere (Rekognition, rows, picture)
 *   POST   /faces/:id/merge    fold another face ({from}) into this one; keeps an audit row
 *   POST   /faces/:id/merge/undo  undo the last merge, when it was into this face
 *   POST   /faces/:id/split    "not the same person": take one photo ({asset_id}) out into a new face
 * No names are stored or accepted.
 */
export function createFacesRouter(d: Deps & Pick<FaceDeps, 'collection'>): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');
  const link = (key: string | null | undefined) => (key ? d.sign(d.bucket, key, FACE_LINK_SECONDS) : Promise.resolve(null));

  // A browser preflight carries no sign-in: answer it before any auth, so it can never be a 401.
  router.options(['/faces', '/faces/:id', '/faces/:id/merge', '/faces/:id/merge/undo', '/faces/:id/split', '/assets/:id/faces', '/assets/:id/faces/scan'], (_req, res) => res.sendStatus(204));

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio faces error', { path: req.path, err: String(err) });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not load faces');
    });

  router.get('/faces', team, wrap(async (_req, res) => {
    const { rows } = await d.db.query(
      `SELECT f.face_id, f.thumb_key, f.created_at, COUNT(DISTINCT x.asset_id) AS photo_count
         FROM faces f
         JOIN face_detections x ON x.face_id = f.face_id
         JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active'
        GROUP BY f.face_id, f.thumb_key, f.created_at
        ORDER BY photo_count DESC, f.created_at DESC
        LIMIT ${FACE_LIST_LIMIT}`
    );
    const data = await Promise.all(rows.map(async (r) => ({ face_id: r.face_id, created_at: r.created_at, photo_count: Number(r.photo_count), thumb_url: await link(r.thumb_key) })));
    res.json({ data });
  }));

  router.get('/faces/:id', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    const { rows: face } = await d.db.query('SELECT face_id, thumb_key, created_at, merged_into FROM faces WHERE face_id = $1', [id]);
    if (!face[0]) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    // An ID that was merged away still opens: the page follows it to the face it became.
    if (face[0].merged_into) return res.json({ data: { face_id: id, merged_into: face[0].merged_into } });
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(Number(req.query.offset)) || 0));
    const { rows } = await d.db.query(
      `SELECT x.id AS detection_id, x.review_state, x.asset_id, x.bbox, x.frame_ms, x.first_ms, x.last_ms, x.frames_seen, a.media_type, a.title, a.original_name, a.storage_key, a.sort_at,
              t.storage_key AS thumb_key, pb.poster_key
         FROM face_detections x
         JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active'
         LEFT JOIN asset_thumbs t ON t.asset_id = x.asset_id
         LEFT JOIN asset_playback pb ON pb.asset_id = x.asset_id
        WHERE x.face_id = $1
        ORDER BY (COALESCE(x.review_state, '') = 'pending') DESC, a.sort_at DESC, x.id
        LIMIT ${PHOTO_PAGE} OFFSET ${offset}`,
      [id]
    );
    const { rows: tot } = await d.db.query(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN x.review_state = 'pending' THEN 1 ELSE 0 END) AS pending
         FROM face_detections x JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active' WHERE x.face_id = $1`,
      [id]
    );
    const photos = await Promise.all(
      rows.map(async (r) => {
        const video = r.media_type === 'video';
        return {
          detection_id: r.detection_id, review_state: r.review_state ?? 'confirmed', asset_id: r.asset_id, name: r.title ?? r.original_name, bbox: r.bbox,
          // A video is shown by its poster (never by the video file itself) and carries when this person is in it.
          media_type: video ? 'video' : 'photo',
          video: video ? { frame_ms: r.frame_ms ?? null, first_ms: r.first_ms ?? null, last_ms: r.last_ms ?? null, frames_seen: r.frames_seen ?? null } : null,
          thumb_url: await link(video ? (r.thumb_key ?? r.poster_key) : (r.thumb_key ?? r.storage_key)),
        };
      })
    );
    const m = await lastMerge(d, id);
    const undo = m ? { merge_id: m.id, merged_from: m.merged_from, merged_at: m.merged_at, merged_by_name: m.merged_by_name, moved: m.moved } : null;
    const { rows: lk } = await d.db.query('SELECT person_id, valid_from, linked_by_name FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [id]);
    const { rows: sg } = await d.db.query("SELECT id, person_id, score FROM face_group_suggestion WHERE face_id = $1 AND state = 'open' ORDER BY score DESC LIMIT 3", [id]);
    res.json({
      data: {
        face_id: face[0].face_id, created_at: face[0].created_at, thumb_url: await link(face[0].thumb_key), photos, last_merge: undo,
        person: lk[0] ? { person_id: lk[0].person_id, linked_at: lk[0].valid_from, linked_by_name: lk[0].linked_by_name ?? null } : null,
        suggestions: sg.map((x) => ({ id: x.id, person_id: x.person_id, score: Number(x.score) })),
        photo_total: Number(tot[0].n),
        photos_offset: offset,
        photos_limit: PHOTO_PAGE,
        pending_count: Number(tot[0].pending ?? 0),
      },
    });
  }));

  router.get('/assets/:id/faces', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Asset not found');
    const { rows } = await d.db.query(
      `SELECT x.face_id, x.bbox, f.thumb_key
         FROM face_detections x JOIN faces f ON f.face_id = x.face_id
        WHERE x.asset_id = $1
        ORDER BY (x.bbox->>'left')::float`,
      [id]
    );
    const { rows: scan } = await d.db.query('SELECT status, reason FROM face_scans WHERE asset_id = $1', [id]);
    const data = await Promise.all(rows.map(async (r) => ({ face_id: r.face_id, bbox: r.bbox, thumb_url: await link(r.thumb_key) })));
    // scan_status: what the scan is doing (queued, scanning, scanned, failed, budget_paused, skipped); a row from before the status column counts as scanned.
    res.json({ data, scanned: !!scan[0], scan_status: scan[0] ? (scan[0].status ?? 'scanned') : null, scan_reason: scan[0]?.reason ?? null });
  }));

  // "Scan this photo": checks, then queues ONE scan (never inline). 202 = queued; the page polls GET /assets/:id/faces.
  router.post('/assets/:id/faces/scan', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Photo not found');
    const r = await requestManualScan(d as any, id, { rescan: req.body?.rescan === true, confirmNamed: req.body?.confirm_named === true });
    if (r.ok) return res.status(202).json({ data: { status: 'queued', rescan: r.rescan } });
    const status = r.code === 'NOT_FOUND' ? 404 : r.code === 'QUEUE_DOWN' || r.code === 'NO_QUEUE' ? 503 : 409;
    res.status(status).json({ code: r.code, message: r.message, ...(r.named === undefined ? {} : { named: r.named }) });
  }));

  router.delete('/faces/:id', team, wrap(async (req: any, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    if (!(await deleteFace(d, id, { oid: req.user.oid, name: req.user.name }))) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    res.status(204).end();
  }));

  router.post('/faces/:id/merge', team, wrap(async (req: any, res) => {
    const from = req.body?.from;
    if (!UUID.test(req.params.id) || typeof from !== 'string' || !UUID.test(from)) return bad(res, 400, 'BAD_REQUEST', 'Say which face to merge in.');
    const r = await mergeFaces(d, req.params.id, from, { oid: req.user.oid, name: req.user.name });
    if (isFailure(r)) return failed(res, r);
    console.log('studio faces: merged', { from, into: req.params.id, by: req.user.oid, moved: r.moved });
    res.status(201).json({ data: { merge_id: r.merge_id, merged_from: from, merged_into: req.params.id, moved: r.moved } });
  }));

  router.post('/faces/:id/merge/undo', team, wrap(async (req: any, res) => {
    if (!UUID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    const r = await undoMerge(d, req.params.id, { oid: req.user.oid, name: req.user.name });
    if (isFailure(r)) return failed(res, r);
    console.log('studio faces: merge undone', { into: req.params.id, by: req.user.oid, moved: r.moved });
    res.json({ data: r });
  }));

  router.post('/faces/:id/split', team, wrap(async (req: any, res) => {
    const asset = req.body?.asset_id;
    if (!UUID.test(req.params.id) || typeof asset !== 'string' || !UUID.test(asset)) return bad(res, 400, 'BAD_REQUEST', 'Say which photo to split off.');
    const r = await splitFace(d, req.params.id, asset, { oid: req.user.oid, name: req.user.name });
    if (isFailure(r)) return failed(res, r);
    console.log('studio faces: split', { from: req.params.id, asset, into: r.face_id, by: req.user.oid });
    res.status(201).json({ data: r });
  }));

  return router;
}
