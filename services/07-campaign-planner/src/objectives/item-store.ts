// Reading a media item with its content. The Publisher reads the same shape to check what it is asked to post.
import type { Db } from '@frys/db';

type Q = Pick<Db, 'query'>;

export const ITEM_COLS = `id, objective_id, kind, channels, paid, caption, link_url, state, position, composed_by,
  approved_by, rejected_reason, created_by, created_at, updated_at`;
export const ITEM_ASSET_COLS = 'item_id, asset_variant_id, caption, position, added_by, added_at';
export const ITEM_REEL_COLS = `item_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
  audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at`;

export interface ItemView {
  id: string;
  objective_id: string;
  /** The objective's status, so the Publisher can refuse a post for an ended or paused objective. */
  objective_status: string;
  kind: string;
  channels: string[];
  paid: boolean;
  caption: string;
  link_url: string | null;
  state: string;
  position: number;
  composed_by: string | null;
  approved_by: string | null;
  rejected_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  assets: any[];
  reel: any | null;
}

const shape = (p: any, objectiveStatus: string, assets: any[], reel: any | null): ItemView => ({
  ...p,
  objective_status: objectiveStatus,
  channels: Array.isArray(p.channels) ? p.channels : [],
  caption: p.caption ?? '',
  paid: !!p.paid,
  link_url: p.link_url ?? null,
  assets,
  reel,
});

/** Every item of an objective (or one, by id), by position. */
export async function readItems(db: Q, objective: { id: string; status: string }, only?: string): Promise<ItemView[]> {
  const params: unknown[] = [objective.id];
  let where = 'objective_id = $1';
  // A removed post leaves the list; its own address still works.
  if (only) where += ` AND id = $${params.push(only)}`;
  else where += " AND state <> 'removed'";
  const items = (await db.query(`SELECT ${ITEM_COLS} FROM media_items WHERE ${where} ORDER BY position, created_at, id`, params)).rows;
  const out: ItemView[] = [];
  for (const p of items) {
    const assets = (await db.query(`SELECT ${ITEM_ASSET_COLS} FROM media_item_assets WHERE item_id = $1 ORDER BY position, added_at`, [p.id])).rows;
    const reel = (await db.query(`SELECT ${ITEM_REEL_COLS} FROM media_item_reels WHERE item_id = $1`, [p.id])).rows[0] ?? null;
    out.push(shape(p, objective.status, assets, reel));
  }
  return out;
}

/** What an item still lacks before it can be submitted. Empty = complete. */
export function incompleteReasons(p: Pick<ItemView, 'kind' | 'caption' | 'channels' | 'assets' | 'reel'>): string[] {
  const missing: string[] = [];
  if (p.kind === 'reel' ? !p.reel : p.assets.length < 1) missing.push(p.kind === 'reel' ? 'a reel' : 'a photo');
  if (!p.caption.trim()) missing.push('a caption');
  if (!p.channels.length) missing.push('a channel');
  return missing;
}

/** What the Reel on a post looks like to the reader. `unknown` = the Reel library could not be read just now. */
export type ReelState = 'ready' | 'making' | 'failed' | 'missing' | 'unknown';
const STATE_OF: Record<string, ReelState> = { complete: 'ready', pending: 'making', processing: 'making', failed: 'failed' };

/**
 * Adds to `item.reel`: state, status, error, title, duration_ms, hidden, missing, used_in (posts that hold this Reel, this one included).
 * Read straight from reel_renders (one query for all items, no Studio call, so any role can read it). Only the two GET routes use it:
 * readItems stays a plain read for the approval routes. A failure never throws: every Reel then gets `state: 'unknown'`.
 * No poster_url: signing a link needs Studio. The portal gets posters from Studio's list (`GET /reels?ids=`).
 */
export async function withReelDetails<T extends { reel: any | null }>(db: Q, items: T[]): Promise<T[]> {
  const ids = [...new Set(items.filter((p) => p.reel).map((p) => p.reel.render_id as string))];
  if (!ids.length) return items;
  let rows: any[] | null = null;
  try {
    rows = (await db.query(
      `SELECT x.id AS render_id, r.status, r.error, r.title, r.duration_ms, r.archived_at IS NOT NULL AS hidden, r.id IS NULL AS missing,
              (SELECT COUNT(*) FROM media_item_reels m WHERE m.render_id = x.id) AS used_in
         FROM unnest($1::uuid[]) AS x(id) LEFT JOIN reel_renders r ON r.id = x.id`,
      [ids]
    )).rows;
  } catch (err) {
    console.error('campaign-planner reel details failed', { err: String((err as Error)?.message ?? err) });
  }
  const by = new Map((rows ?? []).map((r) => [r.render_id, r]));
  for (const p of items) {
    if (!p.reel) continue;
    const r = by.get(p.reel.render_id);
    if (!r) { p.reel.state = 'unknown'; continue; }
    p.reel.missing = !!r.missing;
    p.reel.hidden = !!r.hidden;
    p.reel.used_in = Number(r.used_in);
    p.reel.state = (r.missing ? 'missing' : STATE_OF[r.status] ?? 'unknown');
    p.reel.status = r.status ?? null;
    p.reel.error = r.error ?? null;
    p.reel.title = r.title ?? null;
    p.reel.duration_ms = r.duration_ms ?? null;
  }
  return items;
}
