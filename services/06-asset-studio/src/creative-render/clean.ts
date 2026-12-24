// The clean master: the Reel again, with no overlays and no music, rendered by the existing Reel renderer (renderReel).
// A new reel_renders row is made from the Reel's own spec with overlays emptied. Its id comes from the master id and media version,
// so two jobs for the same master find the same row and the same file (reels/<id>.mp4), and a repeat never makes a second copy.
import { createHash } from 'node:crypto';
import { renderReel, reelKey } from '../reel-render.js';
import { isUuid } from '../creatives/master.js';
import { JobError, type RenderDeps } from './common.js';

export const CLEAN_CREATOR = 'system:creative-render';

/** A stable UUID from (master, media version). Same input, same id. */
export function cleanRenderId(masterId: string, mediaVersion: number): string {
  const h = createHash('sha1').update(`creative-clean:${masterId}:${mediaVersion}`).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

/** The Reel's spec with every overlay removed. Music is not in the spec (the row's audio_id is left empty), so the file has none. */
export function cleanSpec(spec: any): any {
  return { ...spec, overlays: [] };
}

/** Makes (or finds) the clean render of a Reel master and returns its row id and file key. Throws JobError for a problem a retry cannot fix. */
export async function ensureCleanRender(d: RenderDeps, master: any): Promise<{ id: string; key: string }> {
  const src = master.source;
  if (!src || src.kind !== 'reel' || !isUuid(src.reel_render_id)) throw new JobError('Only a Reel can be made into ad videos so far');
  const given = isUuid(src.clean_render_id) ? src.clean_render_id : null;
  const id = given ?? cleanRenderId(master.id, Number(master.media_version));

  const have = await d.db.query('SELECT id, status, storage_key FROM reel_renders WHERE id = $1', [id]);
  if (!have.rows.length) {
    if (given) throw new JobError('The clean video of this creative is gone');
    const orig = await d.db.query('SELECT kind, spec FROM reel_renders WHERE id = $1', [src.reel_render_id]);
    if (!orig.rows.length) throw new JobError('The Reel behind this creative is gone');
    await d.db.query(
      `INSERT INTO reel_renders (id, kind, spec, status, created_by) VALUES ($1, $2, $3::jsonb, 'pending', $4) ON CONFLICT DO NOTHING`,
      [id, orig.rows[0].kind, JSON.stringify(cleanSpec(orig.rows[0].spec)), CLEAN_CREATOR]
    );
  }
  if (have.rows[0]?.status !== 'complete') {
    const r = await renderReel(d, id);
    if (r === 'failed') throw new JobError('The clean video could not be made from the Reel');
  }
  const done = await d.db.query('SELECT status, storage_key FROM reel_renders WHERE id = $1', [id]);
  if (done.rows[0]?.status !== 'complete') throw new JobError('The clean video is not ready'); // a repeat message can pick it up
  if (!given) {
    // Remember the clean row on the master. Not a media edit (no version bump): the pixels the master means did not change.
    await d.db.query(`UPDATE creative_masters SET source = $2::jsonb WHERE id = $1 AND media_version = $3`, [master.id, JSON.stringify({ ...src, clean_render_id: id }), master.media_version]);
  }
  return { id, key: done.rows[0].storage_key ?? reelKey(id) };
}
