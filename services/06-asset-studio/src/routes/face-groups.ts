import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { attachPerson, confirmPending, detachPerson, isOpFailure, splitGroup, undoOp, type OpFailure } from '../face-ops.js';
import { finishErase, previewErase, startErase } from '../face-erase.js';
import { requestErase } from '../face-queue.js';
import { checkPerson } from '../people-check.js';
import { TooManyMerged, mergedIdsOf } from '../people-merges.js';
import { FACE_LINK_SECONDS } from './faces.js';
import type { Deps } from './variants.js';

export const GROUP_PAGE = 60;
export const PEOPLE_PHOTO_PAGE = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message });
const failed = (res: Response, f: OpFailure) => bad(res, f.error === 'NOT_FOUND' ? 404 : 409, f.error, f.message);
const ph = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

/**
 * Face groups and the People link. Staff only (marketing_manager and admins). No names are stored here: a group points at a
 * Mail person id, and the screen turns ids into names with Mail's people lookup.
 *   GET  /face-groups            groups, 60 a page: ?state=unnamed|named|pending|all &sort=photos|newest|suggested &q=<id prefix> &person=<id> &offset=
 *   POST /faces/:id/attach       {person_id, suggestion_id?}  attach a person to a group (staff confirm; nothing is ever attached by a scan)
 *   POST /faces/:id/detach       take the person off
 *   POST /faces/:id/confirm      the faces that joined a named group are right: pending becomes confirmed
 *   POST /faces/:id/suggestions/:sid/reject
 *   POST /faces/:id/split-out    {detection_ids[]}  move chosen photos to a new group
 *   GET  /face-ops               recent changes, newest first, 60 a page
 *   POST /face-ops/:id/undo      undo a change (refused when something newer touched the same faces)
 *   GET  /face-people            people who have a group attached, with counts (for the Library filter)
 *   GET  /face-people/:pid/photos   one person's photos and videos, 60 a page (named, confirmed faces only; follows People merges)
 *   GET  /face-people/:pid/ids      the stored person ids behind a person (themself and merged-in people with a live link), for the Library filter
 *   GET  /face-people/:pid/erase-preview   what "delete this person's face data" would remove (counts), ?also=<id>,<id> for merged-away ids
 *   POST /face-people/:pid/erase           {confirm_groups, also?}  the one real delete: Rekognition, crops, rows, links. Cannot be undone.
 */
export function createFaceGroupsRouter(d: Deps): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');
  const link = (key: string | null | undefined) => (key ? d.sign(d.bucket, key, FACE_LINK_SECONDS) : Promise.resolve(null));
  const ops = { db: d.db, s3: d.s3, bucket: d.bucket };
  const who = (req: any) => ({ oid: req.user.oid as string, name: req.user.name as string | undefined });

  router.options(['/face-groups', '/faces/:id/attach', '/faces/:id/detach', '/faces/:id/confirm', '/faces/:id/suggestions/:sid/reject', '/faces/:id/split-out', '/face-ops', '/face-ops/:id', '/face-ops/:id/undo', '/face-people', '/face-people/:pid/ids', '/face-people/:pid/photos', '/face-people/:pid/erase-preview', '/face-people/:pid/erase'], (_req, res) => res.sendStatus(204));

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio face-groups error', { path: req.path, err: (err as Error)?.name });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not load faces');
    });

  router.get('/face-groups', team, wrap(async (req, res) => {
    const state = ['unnamed', 'named', 'pending', 'all'].includes(String(req.query.state)) ? String(req.query.state) : 'unnamed';
    const sort = ['photos', 'newest', 'suggested'].includes(String(req.query.sort)) ? String(req.query.sort) : 'photos';
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(Number(req.query.offset)) || 0));
    const where = ['f.merged_into IS NULL'];
    const params: unknown[] = [];
    if (state === 'unnamed') where.push('l.person_id IS NULL');
    if (state === 'named' || state === 'pending') where.push('l.person_id IS NOT NULL');
    if (typeof req.query.person === 'string' && req.query.person) {
      if (!UUID.test(req.query.person)) return bad(res, 400, 'BAD_REQUEST', 'person must be an id');
      params.push(req.query.person);
      where.push(`l.person_id = $${params.length}`);
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    if (q) {
      if (!/^[0-9a-f-]{1,36}$/.test(q)) return bad(res, 400, 'BAD_REQUEST', 'Search by the start of a face ID.');
      params.push(`${q}%`);
      where.push(`f.face_id::text LIKE $${params.length}`);
    }
    const from = `FROM faces f
        JOIN face_detections x ON x.face_id = f.face_id
        JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active'
        LEFT JOIN face_group_person l ON l.face_id = f.face_id AND l.valid_to IS NULL
       WHERE ${where.join(' AND ')}`;
    const group = 'GROUP BY f.face_id, f.thumb_key, f.created_at, l.person_id, l.valid_from';
    const having = state === 'pending' ? "HAVING COUNT(DISTINCT CASE WHEN x.review_state = 'pending' THEN x.id END) > 0" : '';
    const order =
      sort === 'newest' ? 'ORDER BY f.created_at DESC, f.face_id'
      : sort === 'suggested' ? "ORDER BY (EXISTS (SELECT 1 FROM face_group_suggestion s WHERE s.face_id = f.face_id AND s.state = 'open')) DESC, COUNT(DISTINCT x.asset_id) DESC, f.face_id"
      : 'ORDER BY COUNT(DISTINCT x.asset_id) DESC, f.created_at DESC, f.face_id';
    const { rows: total } = await d.db.query(`SELECT COUNT(*) AS n FROM (SELECT f.face_id ${from} ${group} ${having}) t`, params);
    const { rows } = await d.db.query(
      `SELECT f.face_id, f.thumb_key, f.created_at, l.person_id, l.valid_from AS linked_at,
              COUNT(DISTINCT CASE WHEN a.media_type <> 'video' THEN x.asset_id END) AS photo_count,
              COUNT(DISTINCT CASE WHEN a.media_type = 'video' THEN x.asset_id END) AS video_count,
              COUNT(DISTINCT CASE WHEN x.review_state = 'pending' THEN x.id END) AS pending_count
         ${from} ${group} ${having} ${order} LIMIT ${GROUP_PAGE} OFFSET ${offset}`,
      params
    );
    const sug = new Map<string, { id: string; person_id: string; score: number }>();
    if (rows.length) {
      const { rows: ss } = await d.db.query(
        `SELECT id, face_id, person_id, score FROM face_group_suggestion WHERE state = 'open' AND face_id IN (${ph(rows.length)}) ORDER BY score ASC`,
        rows.map((r) => r.face_id)
      );
      for (const s of ss) sug.set(s.face_id, { id: s.id, person_id: s.person_id, score: Number(s.score) }); // best (highest) wins: ordered ascending
    }
    const data = await Promise.all(
      rows.map(async (r) => ({
        face_id: r.face_id,
        thumb_url: await link(r.thumb_key),
        created_at: r.created_at,
        photo_count: Number(r.photo_count),
        video_count: Number(r.video_count),
        pending_count: Number(r.pending_count),
        person_id: r.person_id ?? null,
        linked_at: r.linked_at ?? null,
        suggestion: sug.get(r.face_id) ?? null,
      }))
    );
    res.json({ data, total: Number(total[0].n), limit: GROUP_PAGE, offset });
  }));

  router.post('/faces/:id/attach', team, wrap(async (req: any, res) => {
    const person = req.body?.person_id;
    const sid = req.body?.suggestion_id;
    if (!UUID.test(req.params.id) || typeof person !== 'string' || !UUID.test(person) || (sid !== undefined && !(typeof sid === 'string' && UUID.test(sid)))) {
      return bad(res, 400, 'BAD_REQUEST', 'Say which person to attach.');
    }
    // The person must exist in People and be usable (review M5). Studio asks Mail's narrow lookup with the caller's own sign-in.
    let check;
    try {
      check = await checkPerson(person, req.headers.authorization, process.env, (d as any).fetchImpl);
    } catch (err) {
      console.error('studio faces: people check failed', { err: (err as Error)?.name });
      return bad(res, 502, 'PEOPLE_UNAVAILABLE', 'Could not check this person with People. Try again in a minute.');
    }
    if (check === 'missing') return bad(res, 404, 'PERSON_NOT_FOUND', 'That person is not in People.');
    if (check === 'unusable') return bad(res, 409, 'PERSON_NOT_USABLE', 'That record was merged into another one, or is marked deceased. Pick the current record.');
    const r = await attachPerson(ops, req.params.id, person, who(req));
    if (isOpFailure(r)) return failed(res, r);
    // The person looked at this group: faces that joined it earlier and wait for a check are confirmed with it.
    const c = await confirmPending(ops, req.params.id, who(req));
    if (sid) await d.db.query("UPDATE face_group_suggestion SET state = 'accepted', decided_by = $2, decided_at = NOW() WHERE id = $1 AND face_id = $3 AND state = 'open'", [sid, req.user.oid, req.params.id]);
    console.log('studio faces: attached', { face: req.params.id, op: r.op_id, by: req.user.oid });
    res.status(201).json({ data: { op_id: r.op_id, link_id: r.link_id, confirmed: isOpFailure(c) ? 0 : c.confirmed } });
  }));

  router.post('/faces/:id/detach', team, wrap(async (req: any, res) => {
    if (!UUID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    const r = await detachPerson(ops, req.params.id, who(req));
    if (isOpFailure(r)) return failed(res, r);
    console.log('studio faces: detached', { face: req.params.id, op: r.op_id, by: req.user.oid });
    res.json({ data: { op_id: r.op_id } });
  }));

  router.post('/faces/:id/confirm', team, wrap(async (req: any, res) => {
    if (!UUID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Face not found');
    const r = await confirmPending(ops, req.params.id, who(req));
    if (isOpFailure(r)) return failed(res, r);
    res.json({ data: { op_id: r.op_id, confirmed: r.confirmed } });
  }));

  router.post('/faces/:id/suggestions/:sid/reject', team, wrap(async (req: any, res) => {
    if (!UUID.test(req.params.id) || !UUID.test(req.params.sid)) return bad(res, 404, 'NOT_FOUND', 'Suggestion not found');
    const r = await d.db.query("UPDATE face_group_suggestion SET state = 'rejected', decided_by = $3, decided_at = NOW() WHERE id = $1 AND face_id = $2 AND state = 'open'", [req.params.sid, req.params.id, req.user.oid]);
    if (!(r.rowCount ?? 0)) return bad(res, 404, 'NOT_FOUND', 'That suggestion is not open any more.');
    res.json({ data: { rejected: true } });
  }));

  router.post('/faces/:id/split-out', team, wrap(async (req: any, res) => {
    const ids = req.body?.detection_ids;
    if (!UUID.test(req.params.id) || !Array.isArray(ids) || !ids.length || ids.length > 5000 || !ids.every((x: unknown) => typeof x === 'string' && UUID.test(x))) {
      return bad(res, 400, 'BAD_REQUEST', 'Pick the photos to split off.');
    }
    const r = await splitGroup(ops, req.params.id, ids, who(req));
    if (isOpFailure(r)) return failed(res, r);
    console.log('studio faces: split out', { from: req.params.id, into: r.face_id, op: r.op_id, by: req.user.oid, moved: r.moved });
    res.status(201).json({ data: { op_id: r.op_id, face_id: r.face_id, moved: r.moved } });
  }));

  router.get('/face-ops', team, wrap(async (req, res) => {
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(Number(req.query.offset)) || 0));
    const { rows: total } = await d.db.query("SELECT COUNT(*) AS n FROM face_ops WHERE kind <> 'undo'");
    const { rows } = await d.db.query(
      `SELECT o.id, o.kind, o.status, o.person_id, o.actor_name, o.created_at, o.final_at, jsonb_array_length(o.detection_ids) AS n,
              (o.status = 'applied' AND o.final_at IS NULL AND o.kind IN ('merge', 'split', 'attach', 'detach')
               AND NOT EXISTS (SELECT 1 FROM face_op_groups g JOIN face_op_groups g2 ON g2.face_id = g.face_id JOIN face_ops o2 ON o2.id = g2.op_id
                                WHERE g.op_id = o.id AND o2.id <> o.id AND o2.created_at > o.created_at AND o2.kind <> 'confirm' AND o2.status IN ('applying', 'applied') AND (o2.kind <> 'undo' OR o2.status = 'applying'))) AS can_undo
         FROM face_ops o WHERE o.kind <> 'undo' ORDER BY o.created_at DESC, o.id LIMIT ${GROUP_PAGE} OFFSET ${offset}`
    );
    const faces = new Map<string, { face_id: string; role: string }[]>();
    if (rows.length) {
      const { rows: g } = await d.db.query(`SELECT op_id, face_id, role FROM face_op_groups WHERE op_id IN (${ph(rows.length)})`, rows.map((r) => r.id));
      for (const x of g) faces.set(x.op_id, [...(faces.get(x.op_id) ?? []), { face_id: x.face_id, role: x.role }]);
    }
    res.json({
      data: rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, person_id: r.person_id, by: r.actor_name, at: r.created_at, count: Number(r.n), can_undo: !!r.can_undo, faces: faces.get(r.id) ?? [] })),
      total: Number(total[0].n), limit: GROUP_PAGE, offset,
    });
  }));

  router.post('/face-ops/:id/undo', team, wrap(async (req: any, res) => {
    if (!UUID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Change not found');
    const r = await undoOp(ops, req.params.id, who(req));
    if (isOpFailure(r)) return failed(res, r);
    console.log('studio faces: undone', { op: req.params.id, by: req.user.oid, moved: r.moved, skipped: r.skipped });
    res.json({ data: { op_id: r.op_id, moved: r.moved, skipped: r.skipped } });
  }));

  router.get('/face-people', team, wrap(async (_req, res) => {
    const { rows } = await d.db.query(
      `SELECT l.person_id, COUNT(DISTINCT f.face_id) AS groups, COUNT(DISTINCT CASE WHEN a.media_type <> 'video' THEN x.asset_id END) AS photos,
              COUNT(DISTINCT CASE WHEN a.media_type = 'video' THEN x.asset_id END) AS videos
         FROM face_group_person l
         JOIN faces f ON f.face_id = l.face_id AND f.merged_into IS NULL
         JOIN face_detections x ON x.face_id = f.face_id AND (x.review_state IS NULL OR x.review_state = 'confirmed')
         JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active'
        WHERE l.valid_to IS NULL
        GROUP BY l.person_id ORDER BY COUNT(DISTINCT x.asset_id) DESC LIMIT 500`
    );
    res.json({ data: rows.map((r) => ({ person_id: r.person_id, groups: Number(r.groups), photos: Number(r.photos), videos: Number(r.videos) })) });
  }));

  /**
   * The person and every id merged into them (People merge chains, followed by the server with the caller's own sign-in). Answers the
   * request itself and returns null when it cannot go on. Fails closed: a half list would show half a person.
   */
  const personIds = async (req: Request, res: Response): Promise<string[] | null> => {
    if (!UUID.test(req.params.pid)) {
      bad(res, 404, 'NOT_FOUND', 'Person not found');
      return null;
    }
    try {
      const found = await mergedIdsOf(req.params.pid, req.headers.authorization, process.env, (d as any).fetchImpl);
      return [req.params.pid.toLowerCase(), ...(found ?? [])];
    } catch (err) {
      if (err instanceof TooManyMerged) bad(res, 409, 'TOO_BIG', err.message);
      else {
        console.error('studio faces: people merge lookup failed', { err: (err as Error)?.name });
        bad(res, 502, 'PEOPLE_UNAVAILABLE', 'Could not check People for merged records. Try again in a minute.');
      }
      return null;
    }
  };

  /** Ids that carry a live link, out of `ids` (the Library only needs those). */
  router.get('/face-people/:pid/ids', team, wrap(async (req, res) => {
    const ids = await personIds(req, res);
    if (!ids) return;
    const { rows } = await d.db.query(`SELECT DISTINCT person_id FROM face_group_person WHERE valid_to IS NULL AND person_id IN (${ph(ids.length)})`, ids);
    res.json({ data: { ids: rows.map((r) => String(r.person_id)) } });
  }));

  /**
   * Photos and videos of one person, 60 a page, newest first, one tile per photo. Only faces a person NAMED and confirmed
   * (an open link on a live group, review_state confirmed or empty); people merged into this one are included. Nothing is guessed.
   */
  router.get('/face-people/:pid/photos', team, wrap(async (req, res) => {
    const ids = await personIds(req, res);
    if (!ids) return;
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(Number(req.query.offset)) || 0));
    const from = `FROM face_group_person l
        JOIN faces f ON f.face_id = l.face_id AND f.merged_into IS NULL
        JOIN face_detections x ON x.face_id = f.face_id AND (x.review_state IS NULL OR x.review_state = 'confirmed')
        JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active'
       WHERE l.valid_to IS NULL AND l.person_id IN (${ph(ids.length)})`;
    const { rows: tot } = await d.db.query(
      `SELECT COUNT(DISTINCT x.asset_id) AS n, COUNT(DISTINCT f.face_id) AS groups, COUNT(DISTINCT CASE WHEN a.media_type = 'video' THEN x.asset_id END) AS videos ${from}`,
      ids
    );
    const { rows } = await d.db.query(
      `SELECT a.id AS asset_id, a.media_type, a.title, a.original_name, a.storage_key, a.sort_at, t.storage_key AS thumb_key, pb.poster_key,
              MIN(x.frame_ms) AS frame_ms, MIN(x.first_ms) AS first_ms, MAX(x.last_ms) AS last_ms
         ${from.replace('WHERE', 'LEFT JOIN asset_thumbs t ON t.asset_id = a.id LEFT JOIN asset_playback pb ON pb.asset_id = a.id WHERE')}
        GROUP BY a.id, a.media_type, a.title, a.original_name, a.storage_key, a.sort_at, t.storage_key, pb.poster_key
        ORDER BY a.sort_at DESC, a.id LIMIT ${PEOPLE_PHOTO_PAGE} OFFSET ${offset}`,
      ids
    );
    const photos = await Promise.all(
      rows.map(async (r) => {
        const video = r.media_type === 'video';
        return {
          asset_id: r.asset_id, name: r.title ?? r.original_name, media_type: video ? 'video' : 'photo',
          video: video ? { frame_ms: r.frame_ms ?? null, first_ms: r.first_ms ?? null, last_ms: r.last_ms ?? null } : null,
          thumb_url: await link(video ? (r.thumb_key ?? r.poster_key) : (r.thumb_key ?? r.storage_key)),
        };
      })
    );
    res.json({ data: { photos, total: Number(tot[0].n), videos: Number(tot[0].videos), groups: Number(tot[0].groups), offset, limit: PEOPLE_PHOTO_PAGE } });
  }));

  /** The path id plus any merged-away ids the screen knows of (Mail lookup merged_into). At most 500, all ids. */
  const people = (req: Request): string[] | null => {
    const extra = typeof req.query.also === 'string' ? req.query.also.split(',').filter(Boolean) : Array.isArray((req.body as any)?.also) ? (req.body as any).also : [];
    const all = [req.params.pid, ...extra];
    return all.length <= 500 && all.every((x) => typeof x === 'string' && UUID.test(x)) ? [...new Set(all as string[])] : null;
  };

  /**
   * The ids to erase: the path id, what the screen sent, and every id the SERVER finds by following People merges to the end
   * (review M-C: the browser's list is never the only source). Answers the request itself and returns null when it cannot go on.
   */
  const idsFor = async (req: Request, res: Response): Promise<string[] | null> => {
    const sent = people(req);
    if (!sent) {
      bad(res, 400, 'BAD_REQUEST', 'Say which person.');
      return null;
    }
    try {
      const found = await mergedIdsOf(req.params.pid, req.headers.authorization, process.env, (d as any).fetchImpl);
      return [...new Set([...sent, ...(found ?? [])])];
    } catch (err) {
      if (err instanceof TooManyMerged) bad(res, 409, 'TOO_BIG', err.message);
      else {
        console.error('studio faces: people merge lookup failed', { err: (err as Error)?.name });
        bad(res, 502, 'PEOPLE_UNAVAILABLE', 'Could not check People for merged records. Nothing was deleted. Try again in a minute.');
      }
      return null;
    }
  };

  router.get('/face-people/:pid/erase-preview', team, wrap(async (req, res) => {
    const ids = await idsFor(req, res);
    if (!ids) return;
    res.json({ data: await previewErase(d.db, ids) });
  }));

  router.post('/face-people/:pid/erase', team, wrap(async (req: any, res) => {
    const n = req.body?.confirm_groups;
    if (!Number.isInteger(n)) return bad(res, 400, 'BAD_REQUEST', 'Type the number of face groups to confirm.');
    const ids = await idsFor(req, res);
    if (!ids) return;
    const deps = { ...ops, rekognition: d.rekognition, collection: (d as any).collection };
    const started = await startErase(deps, ids, n, who(req));
    if (isOpFailure(started)) return res.status(started.error === 'NOT_FOUND' ? 404 : 409).json({ code: started.error, message: started.message, preview: (started as any).preview });
    // The queue Lambda has 300 s; the API Lambda has 29. Queued: answer 202 and the screen polls GET /face-ops/:id.
    if ((await requestErase({ sqs: (d as any).sqs }, started.op_id)) === 'queued') return res.status(202).json({ data: { op_id: started.op_id, status: 'applying', groups: started.groups } });
    const r = await finishErase(deps, started.op_id);
    // Counts only: never the person, a name or a face in the log.
    console.log('studio faces: person data erased', { groups: r.groups, detections: r.detections, rek_faces: r.rek_faces, by: req.user.oid });
    res.json({ data: { op_id: started.op_id, status: r.groups ? 'applied' : 'applying', ...r } });
  }));

  router.get('/face-ops/:id', team, wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Change not found');
    const { rows } = await d.db.query('SELECT id, kind, status, created_at, done_at FROM face_ops WHERE id = $1', [req.params.id]);
    if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Change not found');
    res.json({ data: { id: rows[0].id, kind: rows[0].kind, status: rows[0].status, at: rows[0].created_at, done_at: rows[0].done_at } });
  }));

  return router;
}
