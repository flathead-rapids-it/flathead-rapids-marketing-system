// Reel validation shared by the objective routes: the limits of a finished render and the body of PUT .../reel.
// What the render must be (the same limits Studio enforces when it renders).
export const REEL_MIN_MS = 3_000;
export const REEL_MAX_MS = 90_000;
export const REEL_WIDTH = 1080;
export const REEL_HEIGHT = 1920;
export const DEFAULT_VOLUME = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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
