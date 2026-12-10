// The music of a Reel post: what is saved, what changes, and the words for it.
// The MP4 is silent by design. Instagram adds the track when it posts (audio_configuration on the container).
import type { AudioTrack } from './api';
import type { ItemReel } from './objectives';

export const PREVIEW_NOTE = 'Preview: Instagram adds the music when it posts.';

/** The PUT .../reel body that changes only the music. PUT replaces the whole row, so every other field is sent again. */
export function reelMusicBody(reel: ItemReel, music: { track: AudioTrack; audio_volume: number; video_volume: number } | { renderTrack: true }): Record<string, unknown> {
  const base: Record<string, unknown> = { render_id: reel.render_id, share_to_feed: reel.share_to_feed, is_ai_generated: reel.is_ai_generated };
  if (reel.cover_ms !== null && reel.cover_ms !== undefined) base.cover_ms = reel.cover_ms;
  // Without audio_id the server copies the track of the render (and keeps nothing if the render has none).
  if ('renderTrack' in music) return base;
  const { track } = music;
  return {
    ...base,
    audio_id: track.audio_id,
    audio_title: track.title,
    audio_artist: track.artist,
    ...(track.duration_ms ? { audio_duration_ms: track.duration_ms } : {}),
    audio_volume: clampVolume(music.audio_volume),
    video_volume: clampVolume(music.video_volume),
  };
}

/** The same row with new volumes (the track stays). */
export function reelVolumeBody(reel: ItemReel, audio_volume: number, video_volume: number): Record<string, unknown> {
  const track = { audio_id: reel.audio_id ?? '', title: reel.audio_title, artist: reel.audio_artist, duration_ms: reel.audio_duration_ms ?? null } as AudioTrack;
  return reelMusicBody(reel, { track, audio_volume, video_volume });
}

export const clampVolume = (n: number) => Math.min(100, Math.max(1, Math.round(Number.isFinite(n) ? n : 100)));

/** "Title by Artist", or null when no track is saved. */
export const savedTrackLabel = (r: Pick<ItemReel, 'audio_id' | 'audio_title' | 'audio_artist'> | null | undefined): string | null =>
  r?.audio_id ? [r.audio_title, r.audio_artist].filter(Boolean).join(' by ') || 'the chosen track' : null;

/** True when the render has a track the post does not use yet: show "Use the render's music". */
export const renderMusicDiffers = (reel: Pick<ItemReel, 'audio_id'>, render: { audio_id?: string | null } | null | undefined): boolean =>
  !!render?.audio_id && render.audio_id !== reel.audio_id;

export interface MusicCheck { accepted: boolean | null; status_code: string | null; message: string; audio_configuration: Record<string, unknown> | null }

/** Plain words for the result of the music check. */
export function checkText(c: MusicCheck): string {
  const cfg = c.audio_configuration;
  const sent = cfg ? ` Sent: track ${String(cfg.audio_id)}, music ${String(cfg.audio_volume)}%, video sound ${String(cfg.video_volume)}%.` : '';
  return `${c.message}${c.accepted ? sent : ''}`;
}
