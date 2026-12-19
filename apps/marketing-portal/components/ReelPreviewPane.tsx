'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { REVEAL_MARGIN, revealSection } from '../lib/scroll';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { frameAt, type Plan } from '@frys/reel-plan';
import ReelStage, { type ReelStageHandle, type SongState } from './ReelStage';
import ReelCropEditor from './ReelCropEditor';
import OverlayHandles from './reel/OverlayHandles';
import type { Overlay } from '@frys/reel-plan';
import type { OverlayArt } from '../lib/preview/overlays';
import { previewWaitText, useStagePhotos } from './useStagePhotos';
import { secondary as btn } from './ui';
import { FPS } from '../lib/preview/clock';
import type { Rect } from '../lib/crop';
import type { Crop, Photo } from '../lib/reels';
import { useLookedPhotos } from './reel/useLookedPhotos';
import type { LookName, PhotoLooks } from '../lib/reel-look';

/** Beat length in output frames, as the render computes it. Without a beat the render default (15) is used. */
export const beatFramesOf = (beatMs: number | null | undefined) => (beatMs && beatMs > 0 ? Math.max(1, Math.round((beatMs * FPS) / 1000)) : 15);

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;

/**
 * How the Timing step is laid out. 'wide': stage beside the controls (tablet and desktop).
 * 'phone': one pinned editor region (stage and transport on top, timeline under it, toolbar at the bottom).
 * 'landscape': a phone on its side, two panes (stage left, timeline and toolbar right), no page scroll.
 */
export type EditorLayout = 'wide' | 'phone' | 'landscape';
export function editorLayoutFor(width: number, height: number): EditorLayout {
  if (width > height && height <= 500) return 'landscape';
  if (width < 768) return 'phone';
  return 'wide';
}

/** The layout for this window, updated on resize and rotate. Read at the first render in the browser so a phone never shows the wide layout for a frame; 'wide' on the server. */
export function useEditorLayout(): EditorLayout {
  const [l, setL] = useState<EditorLayout>(() => (typeof window === 'undefined' ? 'wide' : editorLayoutFor(window.innerWidth, window.innerHeight)));
  useEffect(() => {
    const read = () => setL(editorLayoutFor(window.innerWidth, window.innerHeight));
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  return l;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex="0"]';

/** A bottom sheet over the editor: focus moves in, Tab stays inside, Escape or the backdrop closes it, focus goes back to the button that opened it. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !box.current) return;
      const els = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!els.length) return;
      if (e.shiftKey && document.activeElement === els[0]) {
        e.preventDefault();
        els[els.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === els[els.length - 1]) {
        e.preventDefault();
        els[0].focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      back?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-[55]">
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 bg-black/50" />
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} className="absolute inset-x-0 bottom-0 grid max-h-[80dvh] gap-3 overflow-y-auto overscroll-contain rounded-t-2xl border-t border-neutral-200 bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{label}</h2>
          <button type="button" onClick={onClose} className={btn}>Done</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Overlays on the picture: drawn by the stage, picked and moved by the touch layer over it. */
export type OverlayLayer = { overlays: Overlay[]; art: OverlayArt; selectedId: string | null; totalMs: number; onSelect: (id: string | null) => void; onChange: (o: Overlay) => void };

/** What the Timing step can ask of the preview: move the song clock, stop it, open the crop of one photo. */
export type PreviewPaneHandle = { seek: (ms: number) => void; pause: () => void; play: (fromMs?: number) => void; openCrop: (photoIndex: number) => void; /** Scrolls the picture into view (wide screens, where it can be above the fold). */ reveal: () => void };

/**
 * The 9:16 picture of the Reel, with the song as the clock: play, scrub, pick a photo to see it and set its crop.
 * 'wide': beside the controls. 'phone' and 'landscape': only the stage and the transport (the parent pins them over the timeline);
 * the photo strip opens as a sheet (`photosOpen`). The picture is a preview: the file is made at the last step.
 */
export default function ReelPreviewPane({
  photos, startsMs, plan, beatMs, crops, onCrop, audioUrl, songOffsetMs, volume, onHead, onPlaying, layout = 'wide', side, photosOpen = false, onPhotosClose, overlayLayer, aside, look = 'none', looks, onLookBusy, ref,
}: {
  /** In play order. */
  photos: Photo[];
  /** Where each photo's cut is, in Reel ms (same order). */
  startsMs: number[];
  /** reel-plan/1 of the Reel as it is now. Null while there is none. */
  plan: object | null;
  beatMs: number | null;
  crops: Record<string, Crop>;
  /** Null puts the photo back on its Story crop. */
  onCrop: (variantId: string, crop: Crop | null) => void;
  audioUrl: string | null;
  songOffsetMs: number;
  /** 0 to 1. */
  volume: number;
  onHead?: (ms: number) => void;
  onPlaying?: (playing: boolean) => void;
  layout?: EditorLayout;
  /** Extra buttons next to the transport in the phone layouts (Undo, Redo, Fit). */
  side?: ReactNode;
  /** Phone layouts: show the photo strip and its Crop button in a sheet. */
  photosOpen?: boolean;
  onPhotosClose?: () => void;
  overlayLayer?: OverlayLayer;
  /** Wide layout: controls shown beside the picture (the overlay tray and panel), so the picture stays in view. */
  aside?: ReactNode;
  /** The Reel's look and a look per photo: painted on the preview's photos, under the overlays. */
  look?: LookName;
  looks?: PhotoLooks;
  onLookBusy?: (busy: boolean) => void;
  ref?: Ref<PreviewPaneHandle>;
}) {
  const stage = useRef<ReelStageHandle>(null);
  const wideStage = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [ms, setMs] = useState(0);
  const [sel, setSel] = useState(0);
  const [editing, setEditing] = useState(false);
  const { photos: plain, failed, loading } = useStagePhotos(photos, crops);
  const { photos: sources, busy: lookBusy } = useLookedPhotos(plain, look, looks);
  useEffect(() => { onLookBusy?.(lookBusy); }, [lookBusy, onLookBusy]);
  const [songState, setSongState] = useState<SongState>('none');
  const [muted, setMuted] = useState(false);
  const wait = previewWaitText(loading, photos.length, Object.values(sources).some(Boolean), songState);

  const p = plan as Plan | null;
  const total = p?.total_frames ?? 0;
  const totalMs = Math.round((total * 1000) / FPS);
  const bf = beatFramesOf(beatMs);
  const frame = useMemo(() => (p && p.clips.length ? (n: number) => frameAt(p, n, { beatFrames: bf }) : () => ({ layers: [], flash: 0 })), [p, bf]);

  const onTime = useCallback((t: number) => { setMs(t); onHead?.(t); }, [onHead]);
  const onPlay = useCallback((v: boolean) => { setPlaying(v); onPlaying?.(v); }, [onPlaying]);

  const cur = photos[Math.min(sel, photos.length - 1)];
  const canCrop = (ph: Photo | undefined) => !!ph?.originalUrl && !!ph.storyCrop;
  const custom = (id: string) => !!crops[id];

  useImperativeHandle(ref, () => ({
    seek: (t: number) => stage.current?.seek(t),
    pause: () => stage.current?.pause(),
    reveal: () => revealSection(wideStage.current, { focus: false }),
    play: (t?: number) => void stage.current?.play(t),
    openCrop: (i: number) => {
      if (!canCrop(photos[i])) return;
      setSel(i);
      stage.current?.pause();
      stage.current?.seek(startsMs[i] ?? 0);
      setEditing(true);
    },
  }));

  const compact = layout !== 'wide';

  const stageEl = total > 0 ? (
    <div className="relative size-full">
    <ReelStage
      ref={stage}
      frameAt={frame}
      totalFrames={total}
      photos={sources}
      audioUrl={audioUrl}
      songOffsetMs={songOffsetMs}
      volume={muted ? 0 : volume}
      overlays={overlayLayer?.overlays}
      overlayArt={overlayLayer?.art}
      selectedOverlayId={overlayLayer?.selectedId}
      width={540}
      onTime={onTime}
      onPlayingChange={onPlay}
      onSongState={setSongState}
    />
    {overlayLayer && <OverlayHandles overlays={overlayLayer.overlays} selectedId={overlayLayer.selectedId} headMs={ms} art={overlayLayer.art} totalMs={overlayLayer.totalMs} onSelect={overlayLayer.onSelect} onChange={overlayLayer.onChange} />}
    {wait && (
      <div role="status" className="absolute inset-0 grid place-items-center rounded-lg bg-black/60 p-2 text-center text-xs text-white">
        <span className="grid justify-items-center gap-2">
          <span aria-hidden className="size-5 rounded-full border-2 border-white border-t-transparent motion-safe:animate-spin" />
          {wait}
        </span>
      </div>
    )}
    </div>
  ) : (
    <div className="grid aspect-[9/16] h-full w-full place-items-center rounded-lg bg-neutral-900 p-2 text-center text-xs text-white">Pick photos to see the Reel here.</div>
  );

  const playBlocked = !total || !!wait;
  const muteBtn = (
    <button type="button" aria-pressed={muted} className={`${btn} min-w-24`} onClick={() => setMuted((m) => !m)}>{muted ? 'Unmute' : 'Mute'}</button>
  );
  const playBtn = (
    <button type="button" className={`${btn} ${compact ? 'min-h-14 w-full text-lg' : 'min-w-24'}`} disabled={playBlocked} onClick={() => (playing ? stage.current?.pause() : void stage.current?.play())}>
      {playing ? 'Pause' : 'Play'}
    </button>
  );
  const scrub = (
    <input
      type="range"
      aria-label="Position in the Reel"
      min={0}
      max={Math.max(1, totalMs)}
      step={10}
      value={Math.min(ms, totalMs)}
      disabled={!total}
      onChange={(e) => stage.current?.seek(Number(e.target.value))}
      className="h-11 w-full min-w-0 flex-1"
    />
  );

  const strip = (
    <>
      {failed.length > 0 && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{failed.length} photo{failed.length === 1 ? '' : 's'} could not be shown in the preview. The final Reel is not affected.</p>}
      <ol aria-label="Photos in the Reel" className="flex min-w-0 gap-2 overflow-x-auto pb-1">
        {photos.map((ph, i) => (
          <li key={ph.variantId} className="shrink-0">
            <button
              type="button"
              aria-pressed={i === sel}
              aria-label={`Photo ${i + 1}: ${ph.name}${custom(ph.variantId) ? ', custom crop' : ''}`}
              onClick={() => { setSel(i); stage.current?.seek(startsMs[i] ?? 0); }}
              className={`relative block h-20 w-[45px] overflow-hidden rounded border-2 ${i === sel ? 'border-brand' : 'border-transparent'}`}
            >
              {ph.thumbUrl ? <img src={ph.thumbUrl} alt="" className="size-full object-cover" /> : <span className="block size-full bg-neutral-200 dark:bg-neutral-800" />}
              {custom(ph.variantId) && <span className="absolute inset-x-0 bottom-0 bg-amber-500 text-center text-xs font-semibold text-black">Crop</span>}
            </button>
          </li>
        ))}
      </ol>
      {cur && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 max-w-full truncate text-sm font-medium">Photo {Math.min(sel, photos.length - 1) + 1}: {cur.name}</span>
          <button type="button" className={btn} disabled={!canCrop(cur)} onClick={() => { stage.current?.pause(); onPhotosClose?.(); setEditing(true); }}>Crop</button>
          {custom(cur.variantId) && <button type="button" className={btn} onClick={() => onCrop(cur.variantId, null)}>Reset to Story crop</button>}
          {!canCrop(cur) && <span className="text-xs text-neutral-600 dark:text-neutral-400">The full photo is not available, so the crop cannot be changed here.</span>}
        </div>
      )}
    </>
  );

  const cropEl = editing && cur?.originalUrl && cur.storyCrop && (
    <ReelCropEditor
      imageUrl={cur.originalUrl}
      crop={crops[cur.variantId] ?? cur.storyCrop}
      storyCrop={cur.storyCrop}
      onDone={(r: Rect) => { onCrop(cur.variantId, r); setEditing(false); stage.current?.seek(startsMs[sel] ?? 0); }}
      onCancel={() => setEditing(false)}
    />
  );

  if (compact) {
    const land = layout === 'landscape';
    // Phone: stage on the left (at most 35% of the screen height), transport on the right.
    // On its side the root is `contents`: the parent grid puts the stage in its own column (full height) and the transport over the timeline.
    return (
      <div data-testid="editor-stage" className={land ? 'contents' : 'flex h-[min(35dvh,16rem)] shrink-0 gap-3'}>
        <div className={land ? 'row-span-2 h-full w-[calc((100dvh-var(--maker-chrome,7.5rem))*0.5625)] max-w-[40vw]' : 'aspect-[9/16] h-full shrink-0'}>{stageEl}</div>
        <div className={land ? 'col-start-2 flex min-w-0 flex-wrap items-center gap-1' : 'flex min-w-0 flex-1 flex-col justify-between gap-1'}>
          {land ? <button type="button" className={`${btn} min-w-20`} disabled={playBlocked} onClick={() => (playing ? stage.current?.pause() : void stage.current?.play())}>{playing ? 'Pause' : 'Play'}</button> : playBtn}
          <div className={`flex min-w-0 items-center gap-2 ${land ? 'flex-1 basis-40' : ''}`}>
            {scrub}
            <span className="w-14 shrink-0 text-right text-sm tabular-nums">{mmss(ms)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">{muteBtn}{side}</div>
        </div>
        {photosOpen && (
          <Sheet label="Photos and crop" onClose={() => onPhotosClose?.()}>
            <p className="text-sm text-neutral-700 dark:text-neutral-300">Tap a photo to see it, then Crop to change what part shows.</p>
            {strip}
          </Sheet>
        )}
        {/* A phone on its side can be wider than md, where the crop editor is drawn in place: keep it full screen here. */}
        {cropEl && <div className="fixed inset-0 z-[60] overflow-y-auto bg-white dark:bg-neutral-950">{cropEl}</div>}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 content-start gap-3 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] md:items-start">
      <div ref={wideStage} className={`sticky top-0 z-10 grid min-w-0 gap-2 bg-white/95 py-2 md:static dark:bg-neutral-950/95 ${REVEAL_MARGIN}`}>
        <div className="mx-auto w-full max-w-[11rem] md:max-w-none">{stageEl}</div>
        <div className="flex min-w-0 items-center gap-2">
          {playBtn}
          {muteBtn}
          {scrub}
          <span className="w-16 shrink-0 text-right text-xs tabular-nums">{mmss(ms)}</span>
        </div>
      </div>

      <div className="grid min-w-0 content-start gap-3">
        <p className="text-xs text-neutral-600 dark:text-neutral-400">Preview. It shows the 9:16 picture with your crops. The final file is made in the last step. Tap the picture to play.</p>
        {aside}
        {strip}
        {cropEl}
      </div>
    </div>
  );
}
