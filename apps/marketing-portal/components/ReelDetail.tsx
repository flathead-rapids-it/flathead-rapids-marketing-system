'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import PostLog from './PostLog';
import Wait from './Wait';
import { DriftBadge } from './beat/Transport';
import { Alert, input, msg, primary, secondary } from './ui';
import { findPreview } from '../lib/reelPreview';
import { ApiError, type AudioTrack, type ReelRender, type ReelUsage, type ReelViewUrl } from '../lib/api';
import { alreadyPosted, deleteSheetText, repostWarning, reelMusic, reelTitle } from '../lib/reel-library';
import { audioTimeFor, driftMs, reelLength, renderDone, renderText, resyncTarget, trackLabel } from '../lib/reels';

type Sheet = 'post' | 'delete' | null;

/** The song of a beat Reel: the column Studio fills from PR 1, else the id inside the saved plan. */
function audioIdOf(r: ReelRender): string | null {
  if (r.audio_id) return r.audio_id;
  const id = (r.spec as { beat?: { plan?: { audio?: { audio_id?: unknown } } } } | null | undefined)?.beat?.plan?.audio?.audio_id;
  return typeof id === 'string' ? id : null;
}

/** /reels/view/?id=: the Reel, what can be done with it, and its Post log. */
export default function ReelDetail() {
  const api = useApi();
  const router = useRouter();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [render, setRender] = useState<ReelRender | null>(null);
  const [view, setView] = useState<ReelViewUrl | null>(null);
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [usage, setUsage] = useState<ReelUsage | null>(null);
  const [usageState, setUsageState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Plain words for what is running now (rename, hide, delete, open the post page). Null when nothing is.
  const [working, setWorking] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [viewTry, setViewTry] = useState(0);
  const [viewError, setViewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => setId(new URLSearchParams(window.location.search).get('id')), []);

  // The Reel itself. While it is still being made, ask again every 2 s.
  useEffect(() => {
    if (!id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = (await api.reel(id)).data;
        if (!live) return;
        setRender(r);
        if (!renderDone(r)) timer = setTimeout(() => void load(), 2000);
      } catch (e) {
        if (live) setError(e instanceof ApiError && e.status === 404 ? 'That Reel could not be found.' : msg(e, 'Could not open that Reel.'));
      }
    };
    setError(null);
    void load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, id, reload]);

  const complete = render?.status === 'complete';
  useEffect(() => {
    if (!id || !complete) return;
    let live = true;
    setViewError(null);
    api.reelViewUrl(id).then((v) => live && setView(v)).catch((e) => live && setViewError(msg(e, 'Could not load the video.')));
    return () => {
      live = false;
    };
  }, [api, id, complete, viewTry]);

  // The Post log. A 404 means Studio has no usage call yet (PR 1 not deployed): say so and hide the badges.
  const loadUsage = useCallback(() => {
    if (!id) return;
    api
      .reelUsage(id)
      .then((r) => {
        setUsage(r.data);
        setUsageState('ready');
      })
      .catch((e) => setUsageState(e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'unavailable' : 'error'));
  }, [api, id]);
  useEffect(loadUsage, [loadUsage]);

  const audioId = render ? audioIdOf(render) : null;
  useEffect(() => {
    if (!audioId) return setTrack(null);
    let live = true;
    api.audioTrack(audioId).then((t) => live && setTrack(t)).catch(() => live && setTrack(null));
    return () => {
      live = false;
    };
  }, [api, audioId]);
  // The one-file preview with music, when there is one. Until then (or without one) the silent video plays with the song beside it.
  useEffect(() => {
    if (!id || !complete || !audioId) return setPreview(null);
    let live = true;
    setPreviewing(true);
    void findPreview(api, id, audioId, { live: () => live }).then((u) => {
      if (!live) return;
      setPreview(u);
      setPreviewing(false);
    });
    return () => {
      live = false;
      setPreviewing(false);
    };
  }, [api, id, complete, audioId]);
  useEffect(() => {
    api.audioOffset().then((r) => setOffsetMs(r.offset_ms)).catch(() => setOffsetMs(0));
  }, [api]);

  if (id === undefined) return <main className="mx-auto w-full max-w-5xl p-4"><Wait active message="Opening the Reel" /></main>;
  if (id === null) {
    return (
      <main className="mx-auto grid w-full min-w-0 max-w-5xl grid-cols-1 gap-3 p-4">
        <Alert>No Reel was chosen.</Alert>
        <Link href="/reels/" className={secondary}>Back to Reels</Link>
      </main>
    );
  }

  const title = render ? reelTitle(render) : 'Reel';
  const music = render ? reelMusic(render) ?? (track ? trackLabel(track) : null) : null;
  const posted = alreadyPosted(usage).length > 0;
  const warning = repostWarning(usage);
  const hidden = !!render?.archived_at;

  function openPost(reelId: string) {
    setBusy(true);
    setWorking('Opening the post page');
    router.push(`/campaigns/?reel=${encodeURIComponent(reelId)}`);
  }

  async function rename() {
    if (renaming === null || !render) return;
    setBusy(true);
    setWorking('Saving the name');
    setError(null);
    try {
      const r = (await api.patchReel(render.id, { title: renaming.trim() || null })).data;
      setRender((cur) => (cur ? { ...cur, title: r.title ?? null } : cur));
      setRenaming(null);
    } catch (e) {
      setError(e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Renaming is not available yet.' : msg(e, 'Could not rename the Reel.'));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function hide(archived: boolean) {
    if (!render) return;
    setBusy(true);
    setWorking(archived ? 'Hiding the Reel' : 'Showing the Reel again');
    setError(null);
    try {
      await api.patchReel(render.id, { archived });
      if (archived) return router.replace('/reels/');
      setRender({ ...render, archived_at: null });
      setNotice('The Reel is back in the library.');
    } catch (e) {
      setError(e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Hiding is not available yet.' : msg(e, 'Could not change the Reel.'));
    } finally {
      setBusy(false);
      setWorking(null);
      setSheet(null);
    }
  }

  async function remove() {
    if (!render) return;
    setBusy(true);
    setWorking('Deleting the Reel');
    setError(null);
    try {
      await api.deleteReel(render.id);
      router.replace('/reels/');
    } catch (e) {
      setError(msg(e, 'Could not delete the Reel.'));
      setSheet(null);
      setBusy(false);
      setWorking(null);
    }
  }

  return (
    <main className="mx-auto grid w-full min-w-0 max-w-5xl grid-cols-1 content-start gap-4 p-4">
      <Link href="/reels/" className="hit text-sm underline">‹ Reels</Link>
      {!render && !error && <Wait active message="Opening the Reel" usually="This takes a few seconds." />}
      {error && !render && <Wait active={false} message="" error={error} onRetry={error.includes('could not be found') ? undefined : () => setReload((n) => n + 1)} />}
      {error && render && <Alert>{error}</Alert>}
      <Wait active={!!working} message={working ?? ''} />
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {render && (
        <>
          <header className="grid gap-1">
            {renaming === null ? (
              <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
                {title}
                <button type="button" className="hit text-sm font-normal underline" onClick={() => setRenaming(render.title ?? '')}>Rename</button>
              </h1>
            ) : (
              <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
                <label className="sr-only" htmlFor="reel-title">Reel name</label>
                <input id="reel-title" className={`${input} min-w-0 flex-1`} maxLength={120} value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus />
                <button type="submit" className={primary} disabled={busy}>Save</button>
                <button type="button" className={secondary} onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            )}
            {hidden && <p className="text-sm text-amber-900 dark:text-amber-200">Hidden from the library. <button type="button" className="hit underline" disabled={busy} onClick={() => void hide(false)}>Show it again</button></p>}
          </header>

          <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
            <div>
              {complete && preview ? (
                <video src={preview} poster={view?.poster_url ?? undefined} controls playsInline loop className="aspect-[9/16] w-full max-w-72 rounded-lg bg-black object-cover" aria-label="Reel preview with music" />
              ) : complete && view ? (
                <SyncedPlayer view={view} track={track} offsetMs={offsetMs} />
              ) : (
                <div className="grid aspect-[9/16] w-full max-w-72 content-center gap-2 rounded-lg bg-neutral-200 p-3 text-center text-sm dark:bg-neutral-800">
                  {render.status === 'failed' ? (
                    <Wait active={false} message="" error={renderText(render)} scroll={false} />
                  ) : (
                    <Wait active message={complete ? 'Loading the video' : renderText(render)} usually={complete ? undefined : 'A Reel takes about 1 minute. This page updates by itself.'} error={viewError} onRetry={() => setViewTry((n) => n + 1)} />
                  )}
                </div>
              )}
              {complete && preview == null && previewing && <Wait active message="Adding the music to the preview" usually="Up to 1 minute. You can play the Reel meanwhile." scroll={false} className="mt-2 max-w-72" />}
            </div>
            <div className="grid content-start gap-3">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="text-neutral-600 dark:text-neutral-400">Length</dt>
                <dd>{render.duration_ms ? reelLength(render.duration_ms) : 'unknown'}{render.width && render.height ? ` · ${render.width}x${render.height}` : ''} · {render.kind === 'video' ? 'video' : 'slideshow'}</dd>
                <dt className="text-neutral-600 dark:text-neutral-400">Music</dt>
                <dd>{music ? `♪ ${music} (Instagram adds it)` : 'None, or not known'}</dd>
                <dt className="text-neutral-600 dark:text-neutral-400">Made</dt>
                <dd>{new Date(render.created_at).toLocaleString()}</dd>
                {render.photo_count ? (<><dt className="text-neutral-600 dark:text-neutral-400">Photos</dt><dd>{render.photo_count}</dd></>) : null}
              </dl>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={!complete || busy} onClick={() => (warning ? setSheet('post') : openPost(render.id))}>Post this Reel</button>
                <Link href={`/reels/new/?from=${encodeURIComponent(render.id)}`} className={`${secondary} grid place-items-center`}>Edit plan</Link>
                <Link href={`/reels/new/?from=${encodeURIComponent(render.id)}`} className={`${secondary} grid place-items-center`}>Duplicate</Link>
                <button type="button" className={secondary} disabled={busy || usageState === 'loading'} onClick={() => setSheet('delete')}>{posted ? 'Hide from library' : 'Delete'}</button>
              </div>
              {usageState === 'unavailable' && <p className="text-xs text-neutral-600 dark:text-neutral-400">Earlier posts cannot be checked yet, so there is no repeat-post warning. Check the Post log below or Posts first.</p>}

              {sheet === 'post' && warning && (
                <div role="dialog" aria-label="Post this Reel again" className="grid gap-2 rounded-lg border border-amber-600 p-3 text-sm">
                  <p>{warning}</p>
                  <ul className="list-disc pl-5">
                    {alreadyPosted(usage).map((d) => d.link && <li key={d.channel}><a className="hit underline" href={d.link} target="_blank" rel="noreferrer">Open the earlier {d.channel === 'instagram' ? 'Instagram' : 'Facebook'} post</a></li>)}
                  </ul>
                  <p className="text-xs">A new campaign starts as a dry run and needs approval, as always.</p>
                  <div className="flex gap-2">
                    <button type="button" className={primary} onClick={() => openPost(render.id)}>Yes, post it again</button>
                    <button type="button" className={secondary} onClick={() => setSheet(null)}>Cancel</button>
                  </div>
                </div>
              )}
              {sheet === 'delete' && (
                <div role="dialog" aria-label={posted ? 'Hide this Reel' : 'Delete this Reel'} className="grid gap-2 rounded-lg border border-red-700 p-3 text-sm">
                  <p>{deleteSheetText(title, posted, usage?.campaigns.length ?? 0)}</p>
                  <div className="flex gap-2">
                    {posted ? (
                      <button type="button" className={primary} disabled={busy} onClick={() => void hide(true)}>Hide from library</button>
                    ) : (
                      <button type="button" className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50" disabled={busy} onClick={() => void remove()}>Delete for good</button>
                    )}
                    <button type="button" className={secondary} onClick={() => setSheet(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <PostLog usage={usage} state={usageState} onRetry={() => { setUsageState('loading'); loadUsage(); }} />
        </>
      )}
    </main>
  );
}

/** The finished (silent) Reel with the song beside it. The video is the clock; the song follows it (same rules as the builder's preview). */
function SyncedPlayer({ view, track, offsetMs }: { view: ReelViewUrl; track: AudioTrack | null; offsetMs: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drift, setDrift] = useState<number | null>(null);
  const [songMs, setSongMs] = useState(offsetMs);
  useEffect(() => setSongMs(offsetMs), [offsetMs]);
  const src = track?.preview_url ?? null;
  const lastSeek = useRef(0);
  const shown = useRef(0);

  useEffect(() => {
    if (!playing || !src) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      const a = audio.current;
      if (v && a && !v.paused && !a.paused) {
        const now = performance.now();
        const to = resyncTarget({ audioSec: a.currentTime, videoSec: v.currentTime, offsetMs: songMs, busy: a.seeking || a.readyState < 2, lastSeekAt: lastSeek.current, now });
        if (to != null) {
          lastSeek.current = now;
          a.currentTime = to;
        }
        if (now - shown.current > 250) {
          shown.current = now;
          setDrift(driftMs(a.currentTime, v.currentTime, songMs));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, src, songMs]);

  async function startAt(sec: number) {
    const v = video.current;
    const a = audio.current;
    if (!v) return;
    v.currentTime = sec;
    try {
      if (a && src) {
        a.currentTime = audioTimeFor(sec, songMs);
        lastSeek.current = performance.now();
        await a.play();
      }
      await v.play();
    } catch {
      setFailed(true);
      void v.play().catch(() => undefined);
    }
  }

  async function toggle() {
    const v = video.current;
    if (!v) return;
    if (playing) {
      v.pause();
      audio.current?.pause();
      setDrift(null);
      return;
    }
    await startAt(v.ended ? 0 : v.currentTime);
  }

  return (
    <div className="grid max-w-72 gap-2">
      <div className="aspect-[9/16] w-full overflow-hidden rounded-lg bg-black">
        <video ref={video} src={view.url} poster={view.poster_url ?? undefined} muted playsInline onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => void startAt(0)} className="size-full object-cover" />
      </div>
      {src && <audio ref={audio} src={src} preload="auto" onError={() => setFailed(true)} />}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void toggle()} className={primary}>{playing ? 'Pause' : src ? 'Play with music' : 'Play'}</button>
        {drift != null && <DriftBadge ms={drift} />}
      </div>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">The file has no sound. The song plays beside it from the Meta preview. Instagram may start it elsewhere.</p>
      {track && failed && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">The song preview would not play, so you only see the video.</p>}
    </div>
  );
}
