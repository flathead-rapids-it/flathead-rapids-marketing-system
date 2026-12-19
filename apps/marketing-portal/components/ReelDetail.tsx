'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet';
import { useApi } from './Shell';
import PostLog from './PostLog';
import CopyButton from './CopyButton';
import Wait from './Wait';
import { PAGE_SHELL, PAGE_SHELL_FILL } from './PageShell';
import { Alert, BusyButton, input, msg, primary, secondary } from './ui';
import ActionBar from './ActionBar';
import { useReveal } from './useReveal';
import { REVEAL_MARGIN } from '../lib/scroll';
import { postReason } from '../lib/actionBar';
import { findPreview } from '../lib/reelPreview';
import { ApiError, type AudioTrack, type ReelRender, type ReelUsage, type ReelViewUrl } from '../lib/api';
import { alreadyPosted, clock, deleteSheetText, reelLink, repostWarning, reelMusic, reelTitle, shortId } from '../lib/reel-library';
import { buildReelInput } from '../lib/campaigns';
import { attachProblem, objectiveReelPath, parseReturn, readyInMinutes, returnHref, returnQuery, waitingText, type ReelReturn } from '../lib/reel-draft';
import { objectivesApi } from '../lib/objectives';
import ReelToObjective from './objective/ReelToObjective';
import { useRoles } from './objective/useObjApi';
import { VIEW_ONLY_LINE } from '../lib/post-screen';
import { musicLoading } from '../lib/reelMusic';
import { MOVES_BEFORE_NOTICE, OFF_BEAT_NOTE, RENDER_POLL_MS, audioTimeFor, needsResync, reelLength, renderDone, renderText, resyncTarget, trackLabel } from '../lib/reels';

type Sheet = 'post' | 'delete' | 'again' | null;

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
  const { canWrite } = useRoles();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [render, setRender] = useState<ReelRender | null>(null);
  const [view, setView] = useState<ReelViewUrl | null>(null);
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [trackFailed, setTrackFailed] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [usage, setUsage] = useState<ReelUsage | null>(null);
  const [usageState, setUsageState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Errors that belong to one control show next to it: the name form, and the Post button.
  const [renameError, setRenameError] = useState<string | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  // Plain words for what is running now (rename, hide, delete, open the post page). Null when nothing is.
  const [working, setWorking] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [viewTry, setViewTry] = useState(0);
  const [viewError, setViewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  /** Without a way back, "Post this Reel" asks which Objective gets it. */
  const [choosing, setChoosing] = useState(false);
  const choosingRef = useRef<HTMLDivElement>(null);
  useReveal(choosingRef, choosing);
  /** Which button started the running action, so its own button shows the spinner. */
  const [acting, setActing] = useState<'post' | 'hide' | 'delete' | null>(null);
  const [ready, setReady] = useState(false);
  const wasMaking = useRef(false);

  /** Opened from a campaign post (?campaign=&post=): "Post this Reel" attaches it there instead of starting a new campaign. */
  const [ret, setRet] = useState<ReelReturn | null>(null);
  useEffect(() => {
    setId(new URLSearchParams(window.location.search).get('id'));
    setRet(parseReturn(window.location.search));
  }, []);

  /** Why the post named in the address cannot take a Reel (deleted, no longer a draft, not a Reel post). Then "Post this Reel" asks for another objective. */
  const [gone, setGone] = useState<string | null>(null);
  /** The Reel the post holds now, when it is another one: using this Reel replaces it, so ask first. */
  const [holds, setHolds] = useState<string | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const goneRef = useRef<HTMLDivElement>(null);
  useReveal(goneRef, gone);
  const attached = useRef(false);
  const waits = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (retryTimer.current) clearTimeout(retryTimer.current); }, []);
  // Look at the post before anyone clicks, so a deleted or sent post is said up front.
  useEffect(() => {
    if (!ret?.objective) return;
    let live = true;
    objectivesApi(api).item(ret.campaign, ret.post).then((it) => {
      if (!live) return;
      if (it.kind !== 'reel') setGone('That post is not a Reel post. Choose another objective for this Reel.');
      else if (it.state !== 'draft') setGone('That post is no longer a draft, so its Reel cannot change. Choose another objective for this Reel.');
      else if (it.objective_status === 'ended' || it.objective_status === 'archived') setGone('That objective has ended. Choose another objective for this Reel.');
      else setHolds(it.reel?.render_id && it.reel.render_id !== id ? it.reel.render_id : null);
    }).catch((e) => live && attachProblem(e).kind === 'gone' && setGone(attachProblem(e).text));
    return () => { live = false; };
  }, [api, ret, id]);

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
    if (render && !complete && render.status !== 'failed') wasMaking.current = true;
    else if (complete && wasMaking.current) { wasMaking.current = false; setReady(true); }
  }, [render, complete]);
  // Made on its way from a post: when the Reel is ready, add it without another click. The tab has to stay open.
  const autoDone = useRef(false);
  const openPostRef = useRef<(reelId: string) => void>(() => undefined);
  useEffect(() => {
    if (!ready || !ret || !id || autoDone.current || attached.current) return;
    autoDone.current = true;
    openPostRef.current(id);
  }, [ready, ret, id]);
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
    setTrackFailed(false);
    if (!audioId) return setTrack(null);
    let live = true;
    api.audioTrack(audioId).then((t) => live && setTrack(t)).catch(() => { if (live) { setTrack(null); setTrackFailed(true); } });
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

  if (id === undefined) return <main className={PAGE_SHELL}><Wait active message="Opening the Reel" /></main>;
  if (id === null) {
    return (
      <main className={PAGE_SHELL}>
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

  /** `confirmed`: the person already said yes to a repeat or a hidden Reel, so the planner is told with ?confirm=1. */
  async function attach(reelId: string, to: ReelReturn, confirmed = false) {
    setBusy(true);
    setActing('post');
    setWorking('Adding the Reel to the post');
    setError(null);
    setPostError(null);
    setSheet(null);
    try {
      const input = buildReelInput(reelId);
      // A media item of an Objective, or (old links) a campaign post. Post id = campaign id is the campaign's own post.
      if (to.objective) await api.request('PUT', objectiveReelPath(to.campaign, to.post, confirmed), { render_id: reelId });
      else await (to.post === to.campaign ? api.setCampaignReel(to.campaign, input) : api.setPostReel(to.campaign, to.post, input));
      attached.current = true;
      router.push(returnHref(to));
    } catch (e) {
      const p = attachProblem(e);
      setBusy(false);
      setActing(null);
      setWorking(null);
      if (p.kind === 'confirm') { setAgain(p.text); setSheet('again'); }
      else if (p.kind === 'wait' && waits.current++ < 30) {
        // The planner says the Reel is not done yet: ask again in a moment. The tab has to stay open.
        setNotice(`${p.text} This page adds it when it is ready.`);
        setBusy(true);
        setActing('post');
        retryTimer.current = setTimeout(() => void attach(reelId, to, confirmed), RENDER_POLL_MS);
      }
      else if (p.kind === 'wait') setPostError('The post still cannot take this Reel. Try "Use this Reel" again in a minute.');
      else if (p.kind === 'gone') setGone(p.text);
      else setPostError(p.text);
    }
  }

  /** Repeat check before the call: a Reel that is already in posts, or a post that holds another Reel, is asked about once. */
  function openPost(reelId: string, confirmed = false) {
    if (!ret) return setChoosing(true);
    if (gone) return setChoosing(true);
    const used = render?.used_in ?? 0;
    // With a repeat-post warning, the person has just said yes in the "Post this Reel again" sheet.
    if (!confirmed && ((used > 0 && !warning) || holds)) {
      setAgain(holds ? 'This post already has another Reel. Using this one replaces it. Continue?' : `This Reel is already in ${used} ${used === 1 ? 'post' : 'posts'}. Use it here too?`);
      return setSheet('again');
    }
    void attach(reelId, ret, confirmed);
  }
  openPostRef.current = (reelId) => openPost(reelId);

  async function rename() {
    if (renaming === null || !render) return;
    setBusy(true);
    setWorking('Saving the name');
    setError(null);
    setRenameError(null);
    try {
      const r = (await api.patchReel(render.id, { title: renaming.trim() || null })).data;
      setRender((cur) => (cur ? { ...cur, title: r.title ?? null } : cur));
      setRenaming(null);
    } catch (e) {
      setRenameError(e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Renaming is not available yet.' : msg(e, 'Could not rename the Reel.'));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function hide(archived: boolean) {
    if (!render) return;
    setBusy(true);
    setActing('hide');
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
      setActing(null);
      setWorking(null);
      setSheet(null);
    }
  }

  async function remove() {
    if (!render) return;
    setBusy(true);
    setActing('delete');
    setWorking('Deleting the Reel');
    setError(null);
    try {
      await api.deleteReel(render.id);
      router.replace('/reels/');
    } catch (e) {
      setError(msg(e, 'Could not delete the Reel.'));
      setSheet(null);
      setBusy(false);
      setActing(null);
      setWorking(null);
    }
  }

  return (
    <main className={PAGE_SHELL_FILL}>
      <Link href="/reels/" className="hit text-sm underline">‹ Reels</Link>
      {!render && !error && <Wait active message="Opening the Reel" usually="This takes a few seconds." />}
      {error && !render && <Wait active={false} message="" error={error} onRetry={error.includes('could not be found') ? undefined : () => setReload((n) => n + 1)} />}
      {error && render && <Alert>{error}</Alert>}
      <Wait active={!!working} message={working ?? ''} />
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {ready && <p role="status" className="text-sm font-medium">The Reel is ready.</p>}
      {render && (
        <>
          <header className="grid gap-1">
            {renaming === null ? (
              <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
                {title}
                {canWrite ? <button type="button" className="hit text-sm font-normal underline" onClick={() => setRenaming(render.title ?? '')}>Rename</button> : <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-800">View only</span>}
              </h1>
            ) : (
              <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
                <label className="sr-only" htmlFor="reel-title">Reel name</label>
                <input id="reel-title" className={`${input} min-w-0 flex-1`} maxLength={120} value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus />
                <BusyButton type="submit" busy={working === 'Saving the name'} busyLabel="Saving…" disabled={busy}>Save</BusyButton>
                <button type="button" className={secondary} disabled={busy} onClick={() => { setRenaming(null); setRenameError(null); }}>Cancel</button>
                {renameError && <div className="basis-full"><Alert>{renameError}</Alert></div>}
              </form>
            )}
            {hidden && <p className="text-sm text-amber-900 dark:text-amber-200">Hidden from the library. <button type="button" className="hit underline" disabled={busy} onClick={() => void hide(false)}>Show it again</button></p>}
          </header>

          <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
            <div>
              {complete && preview ? (
                <video src={preview} poster={view?.poster_url ?? undefined} controls playsInline loop className="aspect-[9/16] w-full max-w-72 rounded-lg bg-black object-cover" aria-label="Reel preview with music" />
              ) : complete && view ? (
                <SyncedPlayer view={view} track={track} offsetMs={offsetMs} lengthSec={render.duration_ms ? render.duration_ms / 1000 : null} ownSound={!audioId} waiting={musicLoading(audioId, track?.preview_url, trackFailed)} />
              ) : (
                <div className="grid aspect-[9/16] w-full max-w-72 content-center gap-2 rounded-lg bg-neutral-200 p-3 text-center text-sm dark:bg-neutral-800">
                  {render.status === 'failed' ? (
                    <Wait active={false} message="" error={renderText(render)} scroll={false} />
                  ) : (
                    <Wait active message={complete ? 'Loading the video' : renderText(render)} usually={complete ? undefined : ret ? 'A Reel takes about 1 minute. Keep this tab open: the Reel is added to the post when it is ready.' : 'A Reel takes about 1 minute. This page updates by itself. You can leave: it shows as Rendering in the list.'} error={viewError} onRetry={() => setViewTry((n) => n + 1)} />
                  )}
                </div>
              )}
              {complete && preview == null && previewing && <Wait active message="Adding the music to the preview" usually="Up to 1 minute. You can play the Reel meanwhile." scroll={false} className="mt-2 max-w-72" />}
            </div>
            <div className="grid content-start gap-3">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="text-neutral-600 dark:text-neutral-400">ID</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-2">
                  <code className="rounded bg-neutral-100 px-2 py-1 text-xs dark:bg-neutral-800" title={render.id}>{shortId(render.id)}</code>
                  <CopyButton text={render.id} label="Copy ID" what="Reel ID" />
                  <CopyButton text={reelLink(window.location.origin, render.id)} label="Copy link" what="link to this Reel" />
                </dd>
                <dt className="text-neutral-600 dark:text-neutral-400">Length</dt>
                <dd>{render.duration_ms ? reelLength(render.duration_ms) : 'unknown'}{render.width && render.height ? ` · ${render.width}x${render.height}` : ''} · {render.kind === 'video' ? 'video' : 'slideshow'}</dd>
                <dt className="text-neutral-600 dark:text-neutral-400">Music</dt>
                <dd>{music ? `♪ ${music} (Instagram adds it)` : 'None, or not known'}</dd>
                <dt className="text-neutral-600 dark:text-neutral-400">Made</dt>
                <dd>{new Date(render.created_at).toLocaleString()}</dd>
                {render.photo_count ? (<><dt className="text-neutral-600 dark:text-neutral-400">Photos</dt><dd>{render.photo_count}</dd></>) : null}
              </dl>
              {canWrite && <div className="flex flex-wrap gap-2">
                <button type="button" className={secondary} disabled={busy || usageState === 'loading'} onClick={() => setSheet('delete')}>{posted ? 'Hide from library' : 'Delete'}</button>
              </div>}
              {usageState === 'unavailable' && <p className="text-xs text-neutral-600 dark:text-neutral-400">Earlier posts cannot be checked yet, so there is no repeat-post warning. Check the Post log below or Posts first.</p>}

              {sheet === 'post' && warning && (
                <BottomSheet label="Post this Reel again" onClose={() => setSheet(null)}>
                  <p>{warning}</p>
                  <ul className="list-disc pl-5">
                    {alreadyPosted(usage).map((d) => d.link && <li key={d.channel}><a className="hit underline" href={d.link} target="_blank" rel="noreferrer">Open the earlier {d.channel === 'instagram' ? 'Instagram' : 'Facebook'} post</a></li>)}
                  </ul>
                  <p className="text-xs">A new post starts as a practice run and needs an admin to approve it, as always.</p>
                  <div className="flex flex-wrap gap-2">
                    <BusyButton busy={acting === 'post'} busyLabel="Adding…" onClick={() => openPost(render.id)}>Yes, post it again</BusyButton>
                    <button type="button" className={secondary} onClick={() => setSheet(null)}>Cancel</button>
                  </div>
                </BottomSheet>
              )}
              {sheet === 'again' && again && (
                <BottomSheet label="Use this Reel here?" onClose={() => setSheet(null)}>
                  <p>{again}</p>
                  <div className="flex flex-wrap gap-2">
                    <BusyButton busy={acting === 'post'} busyLabel="Adding…" onClick={() => openPost(render.id, true)}>Yes, use it</BusyButton>
                    <button type="button" className={secondary} onClick={() => setSheet(null)}>Cancel</button>
                  </div>
                </BottomSheet>
              )}
              {choosing && render && <div ref={choosingRef} className={REVEAL_MARGIN}><ReelToObjective reelId={render.id} onClose={() => setChoosing(false)} onDone={(href) => router.push(href)} /></div>}
              {sheet === 'delete' && (
                <BottomSheet label={posted ? 'Hide this Reel' : 'Delete this Reel'} onClose={() => setSheet(null)}>
                  <p>{deleteSheetText(title, posted, usage?.campaigns.length ?? 0)}</p>
                  <div className="flex flex-wrap gap-2">
                    {posted ? (
                      <BusyButton busy={acting === 'hide'} busyLabel="Hiding…" onClick={() => void hide(true)}>Hide from library</BusyButton>
                    ) : (
                      <BusyButton variant="danger" busy={acting === 'delete'} busyLabel="Deleting…" onClick={() => void remove()}>Delete for good</BusyButton>
                    )}
                    <button type="button" className={secondary} onClick={() => setSheet(null)}>Cancel</button>
                  </div>
                </BottomSheet>
              )}
            </div>
          </div>
          <PostLog usage={usage} state={usageState} onRetry={() => { setUsageState('loading'); loadUsage(); }} />
          {gone && <div ref={goneRef} className={REVEAL_MARGIN}><Alert>{gone}</Alert></div>}
          {postError && <Wait active={false} message="" error={postError} onRetry={() => openPost(render.id)} />}
          {!choosing && <ActionBar
            back={canWrite ? { label: 'Duplicate', onClick: () => router.push(`/reels/new/?from=${encodeURIComponent(render.id)}${returnQuery(ret)}`) } : undefined}
            primary={{
              label: ret && !gone ? 'Use this Reel' : 'Post this Reel',
              onClick: () => (warning ? setSheet('post') : openPost(render.id)),
              busy: acting === 'post',
              busyLabel: 'Adding…',
              disabled: !canWrite || !complete || busy,
              reason: !canWrite ? VIEW_ONLY_LINE : ret && !complete && render.status !== 'failed' ? waitingText(readyInMinutes(render.created_at)) : postReason(render.status),
            }}
          />}
        </>
      )}
    </main>
  );
}

/** Moved to ./BottomSheet.tsx; re-exported so older imports keep working. */
export { BottomSheet };

/** The finished (silent) Reel with the song beside it. The video is the clock; the song follows it (same rules as the builder's preview). */
export function SyncedPlayer({ view, track, offsetMs, lengthSec, volume, quiet, ownSound, waiting, onAudioFail }: {
  view: ReelViewUrl; track: AudioTrack | null; offsetMs: number; lengthSec?: number | null; /** Music level 1 to 100. Absent: full. */ volume?: number;
  /** The page says the notes itself: no note or failure line here. */ quiet?: boolean;
  /** No track: play the video's own sound. */ ownSound?: boolean;
  /** The saved track's link is still loading: do not play until it is here, so the video never plays silent. */ waiting?: boolean;
  /** The song could not load or play. */ onAudioFail?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [offBeat, setOffBeat] = useState(false);
  const [songMs, setSongMs] = useState(offsetMs);
  const [now, setNow] = useState(0);
  const [fileLength, setLength] = useState(0);
  // The file's own length, else the length the render recorded.
  const length = fileLength > 0 ? fileLength : (lengthSec ?? 0);
  useEffect(() => setSongMs(offsetMs), [offsetMs]);
  const src0 = track?.preview_url ?? null;
  useEffect(() => {
    if (audio.current) audio.current.volume = Math.min(1, Math.max(0, (volume ?? 100) / 100));
  }, [volume, src0]);

  // Move to a second: the video, and the song with it when it is playing.
  function seek(sec: number) {
    const v = video.current;
    if (!v) return;
    v.currentTime = sec;
    setNow(sec);
    const a = audio.current;
    if (a && src && playing) {
      a.currentTime = audioTimeFor(sec, songMs);
      lastSeek.current = performance.now();
    }
  }
  function fullscreen() {
    const v = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!v) return;
    if (v.requestFullscreen) void v.requestFullscreen().catch(() => undefined);
    else v.webkitEnterFullscreen?.(); // iPhone Safari
  }
  const src = track?.preview_url ?? null;
  useEffect(() => setFailed(false), [src]);
  const fail = () => { setFailed(true); onAudioFail?.(); };
  const lastSeek = useRef(0);
  const strikes = useRef(0);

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
          strikes.current += 1;
          if (strikes.current >= MOVES_BEFORE_NOTICE) setOffBeat(true);
        } else if (!needsResync(a.currentTime, v.currentTime, songMs)) {
          strikes.current = 0;
          setOffBeat(false);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, src, songMs]);

  // The video runs again (resume, or after it waited for data): put the song back at the right second and play it.
  function rejoin() {
    const v = video.current;
    const a = audio.current;
    if (!v || !a || !src || failed || !a.paused) return;
    a.currentTime = audioTimeFor(v.currentTime, songMs);
    lastSeek.current = performance.now();
    strikes.current = 0;
    void a.play().catch(() => undefined);
  }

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
      if (a && src) fail();
      void v.play().catch(() => undefined);
    }
  }

  async function toggle() {
    const v = video.current;
    if (!v) return;
    if (playing) {
      v.pause();
      audio.current?.pause();
      return;
    }
    await startAt(v.ended ? 0 : v.currentTime);
  }

  return (
    <div className="grid max-w-72 gap-2">
      <div className="aspect-[9/16] w-full overflow-hidden rounded-lg bg-black">
        <video ref={video} src={view.url} poster={view.poster_url ?? undefined} muted={!ownSound} playsInline onPlay={() => setPlaying(true)} onPause={() => { setPlaying(false); audio.current?.pause(); }} onWaiting={() => audio.current?.pause()} onPlaying={rejoin} onEnded={() => void startAt(0)} onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onLoadedMetadata={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)} className="size-full object-cover" />
      </div>
      {src && <audio ref={audio} src={src} preload="auto" muted={muted} onError={fail} />}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void toggle()} disabled={!!waiting && !playing} className={primary}>{playing ? 'Pause' : waiting ? 'Getting the music…' : src ? 'Play with music' : 'Play'}</button>
        {src && !failed && <button type="button" onClick={() => setMuted((m) => !m)} aria-pressed={muted} className={secondary}>{muted ? 'Unmute' : 'Mute'}</button>}
        <button type="button" onClick={fullscreen} aria-label="Full screen" className={`${secondary} ml-auto`}>Full screen</button>
      </div>
      <div className="flex items-center gap-2 text-sm tabular-nums">
        <span aria-hidden>{clock(now)}</span>
        <input
          type="range"
          min={0}
          max={length > 0 ? length : 1}
          step={0.1}
          value={Math.min(now, length > 0 ? length : 1)}
          disabled={!(length > 0)}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Position in the Reel"
          aria-valuetext={`${clock(now)} of ${clock(length)}`}
          className="h-11 min-w-0 flex-1"
        />
        <span aria-hidden>{clock(length)}</span>
      </div>
      {!quiet && <p className="text-xs text-neutral-600 dark:text-neutral-400">The file has no sound. The song plays beside it from the Meta preview. Instagram may start it elsewhere.</p>}
      {!quiet && track && failed && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">The song preview would not play, so you only see the video.</p>}
      {src && !failed && offBeat && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">{OFF_BEAT_NOTE}</p>}
    </div>
  );
}
