'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { FPS, bufferClock, decodeSong, elementClock, frameForMs, silentClock, totalMsOf, type PreviewClock } from '../lib/preview/clock';
import { drawFrame, type DrawOptions, type Frame, type Source } from '../lib/preview/draw';
import { drawOverlays, type OverlayArt } from '../lib/preview/overlays';
import type { Overlay } from '@frys/reel-plan';
import { applyLookToData, type LookName } from '../lib/reel-look';

export interface ReelStageHandle {
  /** Start from a Reel position (default: where it is, or 0 at the end). Call from a tap or click the first time: the browser only starts audio then. */
  play(fromMs?: number): Promise<void>;
  pause(): void;
  /** Move to a Reel position. While playing, the song source is stopped and restarted there (the song is never re-seeked in place). */
  seek(ms: number): void;
  getMs(): number;
  /** Draw the frame at the current position again (a video finished a seek). */
  redraw(): void;
}

export interface ReelStageProps {
  /** The picture at an output frame: `(n) => frameAt(plan, n, { beatFrames })` from @frys/reel-plan. Pass a new function when the plan changes. */
  frameAt: (n: number) => Frame;
  totalFrames: number;
  fps?: number;
  /** Decoded, cropped photos by photo_id (see decodePhoto). The owner of the bitmaps closes them. */
  photos: Record<string, Source | undefined>;
  /** Preview file of the song. Omit for a silent preview. */
  audioUrl?: string | null;
  /** Song file time at Reel time 0, in ms (the "Song starts at" field). */
  songOffsetMs?: number;
  volume?: number;
  /** Dotted frame for the app's UI zones. Off by default. */
  safeArea?: boolean;
  /** Dim the part of the photo the crop cuts away. Used on the paused frame. */
  outside?: DrawOptions['outside'];
  /** Stamps, text, logos and frames drawn over the picture at Reel time, with the pictures they need (see lib/preview/overlays.ts). */
  overlays?: Overlay[];
  overlayArt?: OverlayArt;
  /** The overlay being edited: drawn full size even in its pop-in time. */
  selectedOverlayId?: string | null;
  /** A look painted on the whole picture before the overlays (a video Reel; photos get theirs before they reach the stage). */
  look?: LookName;
  /** Canvas width in px; the height follows (9:16). 540 holds 30 fps on most phones (unverified). */
  width?: number;
  /** Called with each frame just before it is drawn (a video preview moves its <video> here). */
  beforeDraw?: (frame: Frame, playing: boolean) => void;
  onTime?: (ms: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  /** Which clock is in use, once known: 'buffer' (best), 'element' (the song could not be decoded) or 'silent'. */
  onClockKind?: (kind: PreviewClock['kind']) => void;
  /** The song's state: 'none' (no song), 'loading' (decoding), 'ready', 'fallback' (plays through an <audio> element). */
  onSongState?: (state: SongState) => void;
  ref?: Ref<ReelStageHandle>;
  className?: string;
}

export type SongState = 'none' | 'loading' | 'ready' | 'fallback';
export const songStateOf = (audioUrl: string | null | undefined, song: { url: string; buffer: AudioBuffer | null; failed: boolean } | null): SongState =>
  !audioUrl ? 'none' : song?.url !== audioUrl ? 'loading' : song.buffer ? 'ready' : 'fallback';

/**
 * A 9:16 canvas that draws `frameAt` every animation frame, driven by the audio clock. Prop-driven: the parent owns the plan, the photos and the transport buttons.
 * Tapping the stage toggles play, which is also the user gesture the browser needs for audio.
 */
export default function ReelStage({ frameAt, totalFrames, fps = FPS, photos, audioUrl, songOffsetMs = 0, volume = 1, safeArea, outside, overlays, overlayArt, selectedOverlayId = null, look = 'none', width = 540, beforeDraw, onTime, onPlayingChange, onClockKind, onSongState, ref, className }: ReelStageProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const height = Math.round((width * 16) / 9);
  const clock = useRef<PreviewClock>(silentClock());
  const ctxRef = useRef<AudioContext | null>(null);
  const [song, setSong] = useState<{ url: string; buffer: AudioBuffer | null; failed: boolean } | null>(null);
  const [playing, setPlayingState] = useState(false);
  const pos = useRef(0);
  const live = useRef({ frameAt, totalFrames, photos, safeArea, outside, beforeDraw, onTime, onPlayingChange, fps, overlays, overlayArt, selectedOverlayId, look });
  live.current = { frameAt, totalFrames, photos, safeArea, outside, beforeDraw, onTime, onPlayingChange, fps, overlays, overlayArt, selectedOverlayId, look };
  const playingRef = useRef(false);
  const totalMs = totalMsOf(totalFrames, fps);

  const draw = useCallback((ms: number) => {
    const c = canvas.current?.getContext('2d');
    if (!c) return;
    const L = live.current;
    const n = frameForMs(ms, L.totalFrames, L.fps);
    const frame = L.frameAt(n);
    L.beforeDraw?.(frame, playingRef.current);
    drawFrame(c, frame, L.photos, width, height, { safeArea: L.safeArea, outside: L.outside });
    if (L.look && L.look !== 'none') {
      try {
        const px = c.getImageData(0, 0, width, height);
        applyLookToData(L.look, px.data);
        c.putImageData(px, 0, 0);
      } catch { /* a picture the browser will not let us read is shown plain */ }
    }
    if (L.overlays?.length && L.overlayArt) drawOverlays(c, L.overlays, ms, width, height, L.overlayArt, L.selectedOverlayId);
  }, [width, height]);

  const setPlaying = useCallback((p: boolean) => {
    playingRef.current = p;
    setPlayingState(p);
    live.current.onPlayingChange?.(p);
  }, []);

  // The song: decode it when fetch allows CORS, else use an <audio> element. The AudioContext starts suspended and is resumed by the tap.
  useEffect(() => {
    if (!audioUrl) { setSong(null); return; }
    const ac = new AbortController();
    const ctx = ctxRef.current ?? (ctxRef.current = new AudioContext());
    decodeSong(ctx, audioUrl, ac.signal)
      .then((buffer) => setSong({ url: audioUrl, buffer, failed: false }))
      .catch(() => { if (!ac.signal.aborted) setSong({ url: audioUrl, buffer: null, failed: true }); });
    return () => ac.abort();
  }, [audioUrl]);

  const songState = songStateOf(audioUrl, song);
  useEffect(() => { onSongState?.(songState); }, [songState, onSongState]);

  // Pick the clock. Keeps the reel position across a change.
  useEffect(() => {
    const wasPlaying = playingRef.current;
    const keep = wasPlaying ? Math.min(clock.current.now(), totalMs) : clock.current.now();
    clock.current.dispose();
    let next: PreviewClock;
    let el: HTMLAudioElement | null = null;
    if (audioUrl && song?.url === audioUrl && song.buffer && ctxRef.current) next = bufferClock(ctxRef.current, song.buffer, songOffsetMs, volume);
    else if (audioUrl && song?.url === audioUrl && song.failed) {
      el = new Audio(audioUrl);
      el.preload = 'auto';
      el.volume = volume;
      next = elementClock(el, songOffsetMs);
    } else next = silentClock();
    clock.current = next;
    pos.current = keep;
    // A song that finishes loading (or a mute) while playing carries on from the same place; it must not stop the picture.
    if (wasPlaying) next.start(keep).catch(() => setPlaying(false));
    else setPlaying(false);
    onClockKind?.(next.kind);
    return () => { next.dispose(); el?.removeAttribute('src'); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new clock only when the song, offset or volume changes
  }, [audioUrl, song, songOffsetMs, volume]);

  // Draw loop while playing.
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const ms = Math.min(clock.current.now(), totalMs);
      pos.current = ms;
      draw(ms);
      live.current.onTime?.(ms);
      if (ms >= totalMs) {
        clock.current.stop();
        pos.current = totalMs;
        setPlaying(false);
        return;
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, draw, totalMs, setPlaying]);

  // Paused: redraw when the plan, photos or options change.
  useEffect(() => {
    if (!playingRef.current) draw(pos.current);
  }, [frameAt, photos, safeArea, outside, overlays, overlayArt, selectedOverlayId, look, draw, totalFrames]);

  const play = useCallback(async (from?: number) => {
    const start = from ?? (pos.current >= totalMs - 1 ? 0 : pos.current);
    if (ctxRef.current?.state === 'suspended') await ctxRef.current.resume().catch(() => undefined);
    await clock.current.start(start);
    pos.current = start;
    setPlaying(true);
  }, [totalMs, setPlaying]);

  const pause = useCallback(() => {
    pos.current = Math.min(clock.current.now(), totalMs);
    clock.current.stop();
    setPlaying(false);
    draw(pos.current);
  }, [totalMs, draw, setPlaying]);

  const seek = useCallback((ms: number) => {
    const t = Math.min(Math.max(ms, 0), totalMs);
    pos.current = t;
    if (playingRef.current) void clock.current.start(t);
    else draw(t);
    live.current.onTime?.(t);
  }, [totalMs, draw]);

  useImperativeHandle(ref, () => ({ play, pause, seek, getMs: () => (playingRef.current ? clock.current.now() : pos.current), redraw: () => { if (!playingRef.current) draw(pos.current); } }), [play, pause, seek, draw]);
  useEffect(() => () => { ctxRef.current?.close().catch(() => undefined); ctxRef.current = null; }, []);

  return (
    <canvas
      ref={canvas}
      width={width}
      height={height}
      role="button"
      tabIndex={0}
      aria-label={playing ? 'Pause the preview' : 'Play the preview'}
      onClick={() => (playing ? pause() : void play())}
      onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (playing) pause(); else void play(); } }}
      className={`block aspect-[9/16] max-h-full w-full cursor-pointer rounded-lg bg-black ${className ?? ''}`}
    />
  );
}
