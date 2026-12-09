// Reel campaigns: the saved reel row, its validation, and the payload the Publisher gets.
// An image campaign has post_kind NULL or 'image' and uses campaign_assets. A reel campaign has
// post_kind 'reel' and exactly one campaign_reels row. The two never mix.
import type { Db } from '@frys/db';
import type { ReelPayload, StudioClient } from './clients.js';

export const REEL_COLS = `campaign_id, render_id, audio_id, audio_title, audio_artist, audio_duration_ms,
  audio_volume, video_volume, share_to_feed, cover_ms, is_ai_generated, added_by, added_at`;

// What the render must be (the same limits Studio enforces when it renders).
export const REEL_MIN_MS = 3_000;
export const REEL_MAX_MS = 90_000;
export const REEL_WIDTH = 1080;
export const REEL_HEIGHT = 1920;
export const DEFAULT_VOLUME = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const isReel = (c: { post_kind?: string | null } | null | undefined): boolean => c?.post_kind === 'reel';

/** True when the campaign has what it posts: at least one asset, or for a reel campaign its reel. */
export async function hasContent(db: Pick<Db, 'query'>, c: { id: string; post_kind?: string | null }): Promise<boolean> {
  const sql = isReel(c) ? 'SELECT 1 FROM campaign_reels WHERE campaign_id = $1' : 'SELECT 1 FROM campaign_assets WHERE campaign_id = $1';
  return (await db.query(sql, [c.id])).rows.length > 0;
}

export interface ReelValues {
  render_id: string;
  audio_id: string | null;
  audio_title: string | null;
  audio_artist: string | null;
  audio_duration_ms: number | null;
  audio_volume: number | null;
  video_volume: number | null;
  share_to_feed: boolean;
  cover_ms: number | null;
  is_ai_generated: boolean;
}

const isInt = (x: unknown, min: number, max: number) => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;
const optText = (x: unknown, max: number) => x === undefined || x === null || (typeof x === 'string' && x.length <= max);

/** Checks the body of PUT /campaigns/:id/reel. A PUT replaces the whole row: a missing field is its default. */
export function parseReelInput(body: any): { values: ReelValues } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be a JSON object' };
  if (typeof body.render_id !== 'string' || !UUID_RE.test(body.render_id)) return { error: 'render_id must be a UUID' };
  const audioId = body.audio_id ?? null;
  if (audioId !== null && (typeof audioId !== 'string' || !AUDIO_ID_RE.test(audioId))) return { error: 'audio_id must be 1-64 letters, digits, - or _' };
  if (!optText(body.audio_title, 200) || !optText(body.audio_artist, 200)) return { error: 'audio_title and audio_artist must be text of at most 200 characters' };
  if (body.audio_duration_ms !== undefined && body.audio_duration_ms !== null && !isInt(body.audio_duration_ms, 0, 3_600_000)) {
    return { error: 'audio_duration_ms must be a whole number of milliseconds' };
  }
  for (const k of ['audio_volume', 'video_volume'] as const) {
    if (body[k] !== undefined && body[k] !== null && !isInt(body[k], 1, 100)) return { error: `${k} must be a whole number from 1 to 100` };
  }
  if (body.cover_ms !== undefined && body.cover_ms !== null && !isInt(body.cover_ms, 0, REEL_MAX_MS)) return { error: 'cover_ms must be a whole number of milliseconds' };
  for (const k of ['share_to_feed', 'is_ai_generated'] as const) {
    if (body[k] !== undefined && typeof body[k] !== 'boolean') return { error: `${k} must be true or false` };
  }
  const withAudio = audioId !== null;
  return {
    values: {
      render_id: body.render_id.toLowerCase(),
      audio_id: audioId,
      audio_title: withAudio ? body.audio_title ?? null : null,
      audio_artist: withAudio ? body.audio_artist ?? null : null,
      audio_duration_ms: withAudio ? body.audio_duration_ms ?? null : null,
      // Volumes mean nothing without a track, so they are kept only with one.
      audio_volume: withAudio ? body.audio_volume ?? DEFAULT_VOLUME : null,
      video_volume: withAudio ? body.video_volume ?? DEFAULT_VOLUME : null,
      share_to_feed: body.share_to_feed ?? true,
      cover_ms: body.cover_ms ?? null,
      is_ai_generated: body.is_ai_generated ?? false,
    },
  };
}

export type ReelFields =
  | { ok: true; kind: 'reel'; variants: []; reel: ReelPayload }
  | { ok: false; status: number; code: string; message: string };

/** The Publisher fields for a reel campaign: the saved row plus a fresh signed link for the file. */
export async function reelFields(
  db: Pick<Db, 'query'>,
  studio: StudioClient,
  campaignId: string,
  authorization: string,
  /** true: `campaignId` is the id of an extra post, and the reel is in campaign_post_reels. */
  extraPost = false
): Promise<ReelFields> {
  const sql = extraPost ? `SELECT ${REEL_COLS.replace('campaign_id', 'post_id')} FROM campaign_post_reels WHERE post_id = $1` : `SELECT ${REEL_COLS} FROM campaign_reels WHERE campaign_id = $1`;
  const row = (await db.query(sql, [campaignId])).rows[0];
  if (!row) return { ok: false, status: 409, code: 'INCOMPLETE', message: 'Campaign has no reel' };
  const r = await studio.reelViewUrl(row.render_id, authorization);
  if (!r.ok) {
    return { ok: false, status: r.kind === 'error' ? 502 : r.kind === 'forbidden' ? 403 : 409, code: 'REEL_UNAVAILABLE', message: `${r.message} (${row.render_id})` };
  }
  const reel: ReelPayload = {
    render_id: row.render_id,
    video_url: r.url,
    storage_key: r.storage_key,
    share_to_feed: row.share_to_feed,
    is_ai_generated: row.is_ai_generated,
  };
  if (row.cover_ms !== null) reel.cover_ms = row.cover_ms;
  if (row.audio_id) reel.audio = { audio_id: row.audio_id, audio_volume: row.audio_volume, video_volume: row.video_volume };
  return { ok: true, kind: 'reel', variants: [], reel };
}
