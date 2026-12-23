// Loads the photos the Reel picker may choose from. One place for the hard rules that need the database:
// an active photo, not rejected by hand, with picker features. media_assets only exists for photos that Media Guard approved
// (services/05-media-catalog/src/lambda.ts creates the row on media.guard.approved), so "approved" holds for every row here.
// A photo with no face_scans row comes back scanned=false and the picker drops it (plan R4).
import type { PickCandidate } from '@frys/reel-plan';
import type { Deps } from './routes/variants.js';

/** Most photos one pick looks at. shortcut: newest first, no paging; at club size one page is enough. Raise or page past ~2000 photos. */
export const POOL_LIMIT = 2000;

const ph = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

export interface PoolOptions {
  /** ISO dates. Filter on the photo's sort date (capture time, else upload time). */
  from?: string;
  to?: string;
}

export interface Pool {
  candidates: PickCandidate[];
  /** Photos that matched but have no picker features yet (the backfill has not reached them). */
  no_features: number;
}

/** Candidate photos with their features, tags and live face ids. Reads only; no face id ever leaves the server. */
export async function loadPool(d: Pick<Deps, 'db'>, opts: PoolOptions = {}): Promise<Pool> {
  // A hidden duplicate (a worse copy of the same picture) is never offered: one picture must not fill two slots.
  const where = [
    "a.media_type = 'photo'",
    "a.status = 'active'",
    "(a.flag IS NULL OR a.flag <> 'reject')",
    "NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = a.id AND dl.state = 'hidden')",
  ];
  const params: unknown[] = [];
  if (opts.from) {
    params.push(opts.from);
    where.push(`a.sort_at >= $${params.length}`);
  }
  if (opts.to) {
    params.push(opts.to);
    where.push(`a.sort_at <= $${params.length}`);
  }
  const { rows } = await d.db.query(
    `SELECT a.id, a.tags, a.captured_at, a.rating, a.flag,
            f.width, f.height, f.sharpness, f.luma, f.contrast, f.hue_hist, f.phash,
            (s.asset_id IS NOT NULL AND (s.status IS NULL OR s.status = 'scanned')) AS scanned
       FROM media_assets a
       LEFT JOIN asset_picker_features f ON f.asset_id = a.id
       LEFT JOIN face_scans s ON s.asset_id = a.id
      WHERE ${where.join(' AND ')}
      ORDER BY a.sort_at DESC, a.id
      LIMIT ${POOL_LIMIT}`,
    params
  );
  const withFeatures = rows.filter((r) => r.phash != null && r.width != null);
  const faces = new Map<string, { ids: string[]; maxW: number }>();
  const ids = withFeatures.filter((r) => r.scanned).map((r) => r.id as string);
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const { rows: det } = await d.db.query(`SELECT asset_id, face_id, bbox FROM face_detections WHERE (review_state IS NULL OR review_state = 'confirmed') AND asset_id IN (${ph(chunk.length)})`, chunk);
    for (const x of det) {
      const e = faces.get(x.asset_id) ?? { ids: [], maxW: 0 };
      e.ids.push(x.face_id);
      e.maxW = Math.max(e.maxW, Number(x.bbox?.width ?? 0));
      faces.set(x.asset_id, e);
    }
  }
  const candidates: PickCandidate[] = withFeatures.map((r) => {
    const f = faces.get(r.id);
    return {
      id: r.id,
      captured_at: r.captured_at ? new Date(r.captured_at).getTime() : null,
      batch: null, // shortcut: upload batch lives in the ingest service; time is the only event signal for now
      tags: Array.isArray(r.tags) ? r.tags.filter((t: unknown): t is string => typeof t === 'string') : [],
      faces: f?.ids ?? [],
      max_face_w: f?.maxW ?? 0,
      scanned: !!r.scanned,
      width: Number(r.width),
      height: Number(r.height),
      sharpness: Number(r.sharpness),
      luma: Number(r.luma),
      contrast: Number(r.contrast),
      hue_hist: Array.isArray(r.hue_hist) ? r.hue_hist.map(Number) : null,
      phash: String(r.phash),
      rating: r.rating ?? null,
      flag: r.flag ?? null,
    };
  });
  return { candidates, no_features: rows.length - withFeatures.length };
}

export interface PhotoInfo {
  name: string;
  /** Storage key of the 480 px thumbnail when there is one, else the original. The caller signs it. */
  key: string;
}

/** Name and picture key for the picked photos. Never reads faces. */
export async function loadPhotoInfo(d: Pick<Deps, 'db'>, ids: string[]): Promise<Map<string, PhotoInfo>> {
  const out = new Map<string, PhotoInfo>();
  if (!ids.length) return out;
  const { rows } = await d.db.query(
    `SELECT a.id, a.title, a.original_name, a.storage_key, t.storage_key AS thumb_key
       FROM media_assets a LEFT JOIN asset_thumbs t ON t.asset_id = a.id
      WHERE a.id IN (${ph(ids.length)})`,
    ids
  );
  for (const r of rows) out.set(r.id, { name: r.title ?? r.original_name, key: r.thumb_key ?? r.storage_key });
  return out;
}
