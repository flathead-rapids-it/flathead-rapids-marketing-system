'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import MusicPicker from './MusicPicker';
import ReelMediaPicker from './ReelMediaPicker';
import ReelRecent, { CopyButton } from './ReelRecent';
import ReelTrim, { type TrimResult } from './ReelTrim';
import VideoBeatPlan from './beat/VideoBeatPlan';
import { DriftBadge } from './beat/Transport';
import SlideshowTimeline, { type SlideshowResult } from './SlideshowTimeline';
import { ApiError, type Asset, type AudioTrack, type BeatBody, type BeatGridData, type ReelCreate, type ReelRender, type ReelViewUrl } from '../lib/api';
import { gridSummary } from '../lib/beat-grid';
import { planMessages } from '../lib/beat-plan';
import { gridUrl } from '../lib/library';
import {
  BEATS_POLL_MS, MIN_PHOTOS, RENDER_GIVE_UP_MS, RENDER_POLL_MS, beatsStep, clampVolume, copyErrorText, audioTimeFor, driftMs, resyncTarget, renderDone, renderText, shortId, slideshowSpec, trackLabel, videoSpec,
  type Photo,
} from '../lib/reels';

type Step = 'music' | 'media' | 'timing' | 'render';
const STEPS: { id: Step; label: string }[] = [
  { id: 'music', label: '1 Music' },
  { id: 'media', label: '2 Photos or video' },
  { id: 'timing', label: '3 Timing' },
  { id: 'render', label: '4 Make and preview' },
];
type Beats = { state: 'idle' } | { state: 'pending' } | { state: 'ready'; grid: BeatGridData } | { state: 'failed'; error: string };

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';
const primary = 'min-h-11 rounded-lg bg-brand px-5 font-semibold text-white disabled:opacity-40';
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Start from a track, add photos or a video, set the timing on the beat, then make the Reel. */
export default function ReelBuilder() {
  const api = useApi();
  const router = useRouter();
  const [step, setStep] = useState<Step>('music');
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [beats, setBeats] = useState<Beats>({ state: 'idle' });
  const [offsetMs, setOffsetMs] = useState(0);
  const [musicVol, setMusicVol] = useState(50);
  const [origVol, setOrigVol] = useState(50);
  const [kind, setKind] = useState<'slideshow' | 'video'>('slideshow');
  const [pickedPhotos, setPickedPhotos] = useState<Asset[]>([]);
  const [pickedVideo, setPickedVideo] = useState<Asset[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [prep, setPrep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slide, setSlide] = useState<SlideshowResult | null>(null);
  const [trim, setTrim] = useState<TrimResult | null>(null);
  const [videoBeat, setVideoBeat] = useState<BeatBody | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [render, setRender] = useState<ReelRender | null>(null);
  const [view, setView] = useState<ReelViewUrl | null>(null);
  const [starting, setStarting] = useState(false);

  // A Library button opens this page as /reels/?photo=ID or /reels/?video=ID.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const id = q.get('photo') ?? q.get('video');
    if (!id) return;
    const isVideo = q.has('video');
    api
      .asset(id)
      .then((a) => {
        setKind(isVideo ? 'video' : 'slideshow');
        (isVideo ? setPickedVideo : setPickedPhotos)([a]);
      })
      .catch((e) => setError(errText(e, 'Could not open that item from the Library.')));
  }, [api]);

  // /reels/?render=ID opens a render that was started before (a reload, a shared link, or Recent Reels).
  const openRender = useCallback(
    async (id: string) => {
      setError(null);
      try {
        const r = (await api.reel(id)).data;
        setRender(r);
        setView(null);
        setStep('render');
        router.replace(`/reels/?render=${encodeURIComponent(r.id)}`);
      } catch (e) {
        setError(e instanceof ApiError && e.status === 404 ? 'That Reel could not be found.' : errText(e, 'Could not open that Reel.'));
      }
    },
    [api, router]
  );
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('render');
    if (id) void openRender(id);
    // Only on first load: later changes of the address come from this page itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    api.audioOffset().then((r) => setOffsetMs(r.offset_ms)).catch(() => setOffsetMs(0));
  }, [api]);

  // Read the beat of the picked track: start the analysis, then ask every 2 s for up to 90 s.
  const trackId = track?.audio_id ?? null;
  useEffect(() => {
    if (!trackId) return setBeats({ state: 'idle' });
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t0 = Date.now();
    setBeats({ state: 'pending' });
    const poll = async () => {
      try {
        const a = await api.audioBeats(trackId);
        if (!live) return;
        const next = beatsStep(a, Date.now() - t0);
        if (next === 'ready') setBeats({ state: 'ready', grid: a as BeatGridData });
        else if (next === 'failed') setBeats({ state: 'failed', error: (a as { error: string }).error });
        else if (next === 'timeout') setBeats({ state: 'failed', error: 'Reading the beat took too long.' });
        else timer = setTimeout(poll, BEATS_POLL_MS);
      } catch (e) {
        if (live) setBeats({ state: 'failed', error: errText(e, 'Could not read the beat.') });
      }
    };
    api.analyzeAudio(trackId).then(() => {
      if (live) void poll();
    }).catch((e) => live && setBeats({ state: 'failed', error: errText(e, 'Could not start reading the beat.') }));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, trackId]);

  const grid = beats.state === 'ready' ? beats.grid : null;

  const onSlide = useCallback((r: SlideshowResult) => setSlide(r), []);
  const onTrim = useCallback((r: TrimResult) => setTrim(r), []);

  /** Each photo needs a complete Story (1080x1920) post image. Make it when it is missing. */
  async function preparePhotos() {
    setError(null);
    const out: Photo[] = [];
    try {
      for (let i = 0; i < pickedPhotos.length; i++) {
        const a = pickedPhotos[i];
        setPrep(`Preparing photo ${i + 1} of ${pickedPhotos.length}…`);
        let list = (await api.variants(a.id)).data;
        if (!list.some((v) => v.preset === 'story')) list = (await api.autoVariants(a.id)).data;
        const story = list.find((v) => v.preset === 'story');
        if (!story || story.status !== 'complete') throw new Error(`“${a.title ?? a.original_name}” is still being prepared. Try again in a moment.`);
        out.push({ assetId: a.id, variantId: story.id, name: a.title ?? a.original_name, thumbUrl: gridUrl(a) });
      }
      setPhotos(out);
      setSlide(null);
      setStep('timing');
    } catch (e) {
      setError(e instanceof ApiError ? (e.status === 422 ? 'Only photos approved by moderation can be used.' : e.message) : e instanceof Error ? e.message : 'Could not prepare the photos.');
    } finally {
      setPrep(null);
    }
  }

  function next() {
    setError(null);
    if (step === 'music') return setStep('media');
    if (step === 'media') {
      if (kind === 'video') return pickedVideo.length ? (setTrim(null), setStep('timing')) : setError('Pick a video first.');
      return pickedPhotos.length >= MIN_PHOTOS ? void preparePhotos() : setError(`Pick at least ${MIN_PHOTOS} photos.`);
    }
    if (step === 'timing') setStep('render');
  }

  // With a video beat plan the plan sets the section and the length, so only the crop has to be valid.
  const timingOk = kind === 'video' ? !!trim?.crop && (!!videoBeat || trim.problems.length === 0) : !!slide && slide.problems.length === 0;
  const beatMode = kind === 'video' ? !!videoBeat : !!slide?.beat;
  const plainNote = track && !grid && beats.state === 'failed' ? `Plain timing is used because the beat could not be read (${beats.error}).` : track && !grid && beats.state === 'pending' ? 'The beat is still being read.' : null;

  async function startRender() {
    setError(null);
    setStarting(true);
    setView(null);
    setNotes([]);
    try {
      let body: ReelCreate | null = null;
      if (kind === 'video' && trim?.crop && pickedVideo[0]) {
        body = videoBeat ? { kind: 'video', spec: { asset_id: pickedVideo[0].id, crop: trim.crop }, beat: videoBeat } : videoSpec(pickedVideo[0].id, trim.startMs, trim.endMs, trim.crop);
      } else if (kind === 'slideshow' && slide?.beat) {
        // The plan is re-checked here so a problem shows in plain words before anything is rendered. The server checks it again.
        const checked = await api.checkPlan(slide.beat);
        if (checked.errors.length) return setError(checked.errors[0].message);
        setNotes(planMessages({ errors: [], warnings: checked.warnings }));
        body = { kind: 'slideshow', beat: { request: slide.beat.request, plan: checked } };
      } else if (slide) body = slideshowSpec(slide.photos, slide.photoMs, slide.motion, slide.fadeMs);
      if (!body) return setError('Nothing to make yet.');
      const made = (await api.createReel(body)).data;
      setRender(made);
      router.replace(`/reels/?render=${encodeURIComponent(made.id)}`);
    } catch (e) {
      setError(errText(e, 'Could not start making the Reel.'));
    } finally {
      setStarting(false);
    }
  }

  // Ask how the render is going every 2 s until it ends (or 15 minutes).
  const renderId = render?.id ?? null;
  const renderFinished = render ? renderDone(render) : true;
  useEffect(() => {
    if (!renderId || renderFinished) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const t0 = Date.now();
    const poll = async () => {
      try {
        const r = (await api.reel(renderId)).data;
        if (!live) return;
        setRender(r);
        if (!renderDone(r)) timer = setTimeout(poll, RENDER_POLL_MS);
      } catch (e) {
        if (!live) return;
        if (Date.now() - t0 > RENDER_GIVE_UP_MS) setError('Still working. Check back later.');
        else timer = setTimeout(poll, RENDER_POLL_MS * 2);
        if (e instanceof ApiError && e.status === 404) setError('The Reel could not be found.');
      }
    };
    timer = setTimeout(poll, RENDER_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, renderId, renderFinished]);

  useEffect(() => {
    if (render?.status !== 'complete') return;
    let live = true;
    api.reelViewUrl(render.id).then((v) => live && setView(v)).catch((e) => live && setError(errText(e, 'Could not open the finished Reel.')));
    return () => {
      live = false;
    };
  }, [api, render?.id, render?.status]);

  const frameThumb = view?.poster_url ?? (kind === 'video' ? pickedVideo[0]?.poster_url : photos[0]?.thumbUrl ?? pickedPhotos[0]?.thumb_url) ?? track?.cover_url ?? null;
  const idx = STEPS.findIndex((s) => s.id === step);

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 p-4 lg:grid-cols-[1fr_20rem]">
      <div className="grid content-start gap-4">
        <h1 className="text-xl font-semibold">Make a Reel</h1>
        <ol className="flex flex-wrap gap-1" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button type="button" aria-current={i === idx ? 'step' : undefined} disabled={i > idx} onClick={() => setStep(s.id)} className={`min-h-11 rounded-lg px-3 text-sm font-medium ${i === idx ? 'bg-brand text-white' : 'border border-neutral-300 disabled:opacity-40 dark:border-neutral-700'}`}>
                {s.label}
              </button>
            </li>
          ))}
        </ol>

        {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}

        {step === 'music' && (
          <>
            <p className="text-sm text-neutral-700 dark:text-neutral-300">Start with a song. The cuts will land on its beat. You can also skip music.</p>
            <MusicPicker selectedId={trackId} onPick={setTrack} />
            {track && (
              <div className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <p className="text-sm font-medium">Picked: {trackLabel(track)}</p>
                <p aria-live="polite" className="text-sm">
                  {beats.state === 'pending' && 'Reading the beat… (a few seconds)'}
                  {beats.state === 'ready' && `Beat found: ${gridSummary(beats.grid)}.`}
                  {beats.state === 'failed' && `Could not read the beat: ${beats.error} You can still go on and set seconds per photo.`}
                </p>
                <label className="grid gap-1 text-sm">
                  Music volume: {musicVol}
                  <input type="range" min={1} max={100} value={musicVol} onChange={(e) => setMusicVol(clampVolume(Number(e.target.value)))} className="h-11" />
                </label>
                {kind === 'video' && (
                  <label className="grid gap-1 text-sm">
                    Original sound volume: {origVol}
                    <input type="range" min={1} max={100} value={origVol} onChange={(e) => setOrigVol(clampVolume(Number(e.target.value)))} className="h-11" />
                  </label>
                )}
                <button type="button" className={`${btn} justify-self-start`} onClick={() => setTrack(null)}>Remove the song</button>
              </div>
            )}
          </>
        )}

        {step === 'media' && (
          <>
            <fieldset className="flex flex-wrap gap-3 text-sm">
              <legend className="mb-1 font-medium">What goes in the Reel?</legend>
              {(['slideshow', 'video'] as const).map((k) => (
                <label key={k} className="flex min-h-11 items-center gap-2">
                  <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} className="size-5" />
                  {k === 'slideshow' ? 'Photos (3 to 12)' : 'One video'}
                </label>
              ))}
            </fieldset>
            {kind === 'slideshow' ? <ReelMediaPicker key="p" mode="photo" selected={pickedPhotos} onChange={setPickedPhotos} /> : <ReelMediaPicker key="v" mode="video" selected={pickedVideo} onChange={setPickedVideo} />}
            {prep && <p aria-live="polite" className="text-sm">{prep}</p>}
          </>
        )}

        {step === 'timing' && kind === 'slideshow' && (
          <>
            {!grid && <p className="text-sm text-neutral-700 dark:text-neutral-300">{track ? 'No beat data for this song, so set seconds per photo.' : 'No song picked: set seconds per photo.'}</p>}
            {beats.state === 'pending' && <p aria-live="polite" className="text-sm">Still reading the beat…</p>}
            {beats.state !== 'pending' && (
              <SlideshowTimeline key={`${trackId}-${grid ? 'g' : 'f'}-${photos.map((p) => p.variantId).join(',')}`} photos={photos} grid={grid} offsetMs={offsetMs} trackId={trackId} onResult={onSlide} />
            )}
            {grid && offsetMs === 0 && <p className="text-xs text-neutral-600 dark:text-neutral-400">Instagram start not yet checked. Timing may be off by a fraction of a second.</p>}
          </>
        )}

        {step === 'timing' && kind === 'video' && pickedVideo[0] && (
          <>
            <ReelTrim asset={pickedVideo[0]} onResult={onTrim} />
            {grid && trim?.durationMs ? <VideoBeatPlan grid={grid} offsetMs={offsetMs} trackId={trackId} durationMs={trim.durationMs} onPlan={setVideoBeat} /> : null}
          </>
        )}

        {step === 'render' && (
          <section aria-label="Make the Reel" className="grid gap-3">
            <p className="text-sm">
              {kind === 'video' ? 'One video' : `${slide?.photos.length ?? 0} photos`}, {(((kind === 'video' ? (trim ? trim.endMs - trim.startMs : 0) : slide?.totalMs) ?? 0) / 1000).toFixed(1)} s{track ? `, music: ${trackLabel(track)}` : ', no music'}.
            </p>
            {beatMode && <p className="text-sm">{kind === 'video' ? 'Speed changes follow the beat.' : 'Cuts land on the beat.'}</p>}
            {plainNote && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{plainNote} The Reel is made with plain timing: {kind === 'video' ? 'your trim' : 'seconds per photo'}, no cuts on the beat.</p>}
            {notes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-900 dark:text-amber-100">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            {track && <p className="text-xs text-neutral-600 dark:text-neutral-400">The music is added by Instagram when you post. Facebook gets no Meta music. This preview is approximate: Instagram cannot preview a Reel with attached audio.</p>}
            <button type="button" className={`${primary} justify-self-start`} disabled={starting || !timingOk || (!!render && !renderDone(render))} onClick={() => void startRender()}>
              {render?.status === 'failed' ? 'Try again' : render ? 'Make it again' : 'Make the Reel'}
            </button>
            {render && (
              <div className="grid gap-1 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${render.status === 'failed' ? 'border-red-700 text-red-700 dark:border-red-300 dark:text-red-300' : 'border-neutral-400'}`}>{render.status}</span>
                  <span>Render <code title={render.id}>{shortId(render.id)}</code></span>
                  <CopyButton text={render.id} label="Copy ID" />
                  <time dateTime={render.created_at} className="text-xs text-neutral-600 dark:text-neutral-400">{new Date(render.created_at).toLocaleString()}</time>
                </p>
                <p aria-live="polite" className={render.status === 'failed' ? 'text-red-700 dark:text-red-300' : ''}>{renderText(render)}</p>
                {render.status === 'failed' && <CopyButton text={copyErrorText(render)} label="Copy error" />}
              </div>
            )}
            <ReelRecent
              key={render ? `${render.id}-${render.status}` : 'none'}
              openId={render?.id ?? null}
              onOpen={(id) => void openRender(id)}
              onDeleted={(id) => {
                if (render?.id !== id) return;
                setRender(null);
                setView(null);
                router.replace('/reels/');
              }}
            />
            {render?.status === 'complete' && view && <ReelPlayer view={view} track={track} offsetMs={offsetMs} musicVol={musicVol} id={render.id} />}
          </section>
        )}

        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" className={btn} disabled={idx === 0 || !!prep} onClick={() => setStep(STEPS[idx - 1].id)}>Back</button>
          {step !== 'render' && (
            <button type="button" className={primary} disabled={!!prep || (step === 'timing' && !timingOk)} onClick={next}>
              {step === 'music' && !track ? 'Skip music' : 'Next'}
            </button>
          )}
        </div>
      </div>

      <aside aria-label="Reel preview" className="hidden content-start gap-2 lg:grid">
        <div className="relative aspect-[9/16] w-full overflow-hidden rounded-lg bg-neutral-900 text-white">
          {frameThumb && <img src={frameThumb} alt="" className="size-full object-cover opacity-80" />}
          <span className="absolute inset-x-0 bottom-0 bg-black/60 p-2 text-xs">{track ? trackLabel(track) : 'No music yet'}</span>
        </div>
      </aside>
    </main>
  );
}

/** The finished (silent) Reel with the song beside it. One button starts both inside one tap; the music follows the video. */
function ReelPlayer({ view, track, offsetMs, musicVol, id }: { view: ReelViewUrl; track: AudioTrack | null; offsetMs: number; musicVol: number; id: string }) {
  const api = useApi();
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [audioFailed, setAudioFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [drift, setDrift] = useState<number | null>(null);
  // Where the song starts for Reel time 0. Preview only: it starts at the checked Instagram offset and changes nothing in the render.
  const [songMs, setSongMs] = useState(offsetMs);

  // The preview link lasts about 1.5 days, so ask for a fresh one when the player opens.
  useEffect(() => {
    if (!track) return;
    let live = true;
    api.audioTrack(track.audio_id).then((t) => live && setSrc(t.preview_url)).catch(() => live && setAudioFailed(true));
    return () => {
      live = false;
    };
  }, [api, track]);

  useEffect(() => {
    if (audio.current) audio.current.volume = musicVol / 100;
  }, [musicVol, src]);

  // One clock: the video. The song follows it. It is moved only past 120 ms, never while seeking, and not twice within 500 ms.
  const lastSeek = useRef(0);
  const raf = useRef(0);
  const shown = useRef(0);
  const follow = useCallback(() => {
    const v = video.current;
    const a = audio.current;
    if (v && a && src && !v.paused && !a.paused) {
      const t = performance.now();
      const to = resyncTarget({ audioSec: a.currentTime, videoSec: v.currentTime, offsetMs: songMs, busy: a.seeking || a.readyState < 2, lastSeekAt: lastSeek.current, now: t });
      if (to != null) {
        lastSeek.current = t;
        a.currentTime = to;
      }
      if (t - shown.current > 250) {
        shown.current = t;
        setDrift(driftMs(a.currentTime, v.currentTime, songMs));
      }
    }
    raf.current = requestAnimationFrame(follow);
  }, [src, songMs]);

  useEffect(() => {
    if (!playing) return;
    raf.current = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, follow]);

  /** Start both from `fromSec` of the Reel. The song starts first; the picture starts when the song is running. */
  async function startAt(fromSec: number) {
    const v = video.current;
    const a = audio.current;
    if (!v) return;
    v.currentTime = fromSec;
    try {
      if (a && src) {
        a.currentTime = audioTimeFor(fromSec, songMs);
        lastSeek.current = performance.now();
        await a.play();
      }
      await v.play();
    } catch {
      setAudioFailed(true);
      void v.play().catch(() => undefined);
    }
  }

  async function toggle() {
    const v = video.current;
    const a = audio.current;
    if (!v) return;
    if (playing) {
      v.pause();
      a?.pause();
      setDrift(null);
      return;
    }
    await startAt(v.ended ? 0 : v.currentTime);
  }

  function changeSongStart(sec: number) {
    const ms = Math.max(0, Math.round(sec * 1000));
    setSongMs(ms);
    const a = audio.current;
    const v = video.current;
    if (a && v && src) {
      lastSeek.current = performance.now();
      a.currentTime = audioTimeFor(v.currentTime, ms);
    }
  }

  return (
    <div className="grid gap-2">
      <div className="mx-auto aspect-[9/16] w-full max-w-72 overflow-hidden rounded-lg bg-black">
        <video
          ref={video}
          src={view.url}
          poster={view.poster_url ?? undefined}
          muted
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => void startAt(0)}
          className="size-full object-cover"
        />
      </div>
      {src && <audio ref={audio} src={src} preload="auto" onError={() => setAudioFailed(true)} />}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void toggle()} className="min-h-11 rounded-lg bg-brand px-5 font-semibold text-white">{playing ? 'Pause' : 'Play with music'}</button>
        {drift != null && <DriftBadge ms={drift} />}
        {src && (
          <label className="flex items-center gap-2 text-sm">
            Song starts at (s)
            <input type="number" min={0} step={0.05} value={songMs / 1000} onChange={(e) => changeSongStart(Number(e.target.value) || 0)} className="min-h-11 w-24 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
          </label>
        )}
      </div>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">The file has no sound. The song plays beside it, from the Meta preview. Instagram may start the song somewhere else. Change "Song starts at" to hear other starts.</p>
      {track && audioFailed && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">The song preview would not play, so you only see the video.</p>}
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Reel file ID: <code>{id}</code>. Adding it to a campaign comes with the campaign Reel screens.</p>
    </div>
  );
}
