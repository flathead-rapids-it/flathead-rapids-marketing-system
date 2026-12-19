'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from './Shell';
import MusicPicker from './MusicPicker';
import Wait from './Wait';
import { PAGE_SHELL, PAGE_SHELL_BASE, PAGE_SHELL_FILL } from './PageShell';
import ReelMediaPicker from './ReelMediaPicker';
import ReelSuggest from './ReelSuggest';
import ReelPickedStrip from './ReelPickedStrip';
import ReelPickHow from './ReelPickHow';
import ReelTrim, { type TrimResult } from './ReelTrim';
import { VideoOverlays } from './reel/VideoOverlays';
import LookRow, { LookProvider, useLookInUrl } from './reel/LookRow';
import { initialLook, readLook, readPhotoLooks, withLook, type LookName } from '../lib/reel-look';
import VideoBeatPlan from './beat/VideoBeatPlan';
import NotFound from './NotFound';
import CopyLink from './CopyLink';
import SlideshowTimeline, { type SlideshowInitial, type SlideshowResult } from './SlideshowTimeline';
import { ApiError, type Asset, type AudioTrack, type BeatBody, type BeatGridData, type ReelCreate, type ReelPlan, type Variant } from '../lib/api';
import { gridSummary } from '../lib/beat-grid';
import { readParam, setParams, URL_EVENT } from '../lib/deeplink';
import { primary, secondary } from './ui';
import { useReveal } from './useReveal';
import { REVEAL_MARGIN } from '../lib/scroll';
import { defaultPane, flowRank, mediaReason, nextOnMedia, parsePane, prepareAction, reachablePane, type Pane } from '../lib/reel-pick-flow';
import { musicFromSearch } from '../lib/music-url';
import { useElapsedSeconds } from '../lib/useElapsedSeconds';
import { setEditorMode } from '../lib/nav';
import { STEP_ORDER, parseView, asDraft, draftHasPicks, listDrafts, loadDraft, newDraftId, parseReturn, parseStep, reachableStep, returnQuery, saveDraft, savedAgo, type ReelDraft, type Step } from '../lib/reel-draft';
import { pacingFor, planMessages } from '../lib/beat-plan';
import { MOOD_LABEL } from '../lib/music-filter';
import { sizingLengthMs } from '@frys/reel-plan';
import { paceText } from '../lib/reel-suggest';
import { overlayProblems, readOverlays, withOverlays, type Overlay } from '../lib/reel-overlays';
import { assetIdFromKey, parseReopen } from '../lib/reel-reopen';
import { hasPlanErrors } from '../lib/speed-edit';
import { gridUrl } from '../lib/library';
import { firstReason, makePrimary } from '../lib/actionBar';
import ActionBar from './ActionBar';
import { BEATS_POLL_MS, BEAT_SKIPPED, MIN_PHOTOS, SECOND_POLL_MS, STYLE_LABEL, beatFailText, beatsStep, secondPending, clampVolume, planToClips, reelMeta, slideshowSpec, trackLabel, trimEdited, videoReelBody, type Photo } from '../lib/reels';

const STEPS: { id: Step; label: string }[] = [
  { id: 'music', label: '1 Music' },
  { id: 'media', label: '2 Photos or video' },
  { id: 'timing', label: '3 Timing and crop' },
  { id: 'render', label: '4 Make' },
];
type Beats = { state: 'idle' } | { state: 'pending' } | { state: 'ready'; grid: BeatGridData } | { state: 'failed'; error: string };

/** Where the Timing step starts when it opens again: the cuts (beat mode) or seconds (plain mode) it last reported. */
const slideToInitial = (s: SlideshowResult): SlideshowInitial => ({
  clips: s.beat ? planToClips(s.beat.plan as Pick<ReelPlan, 'clips'>, s.photos.map((p) => p.variantId)) : null,
  photoMs: s.beat ? null : s.photoMs,
  motion: s.motion,
  fadeMs: s.fadeMs,
  crops: s.crops,
  frames: s.frames,
  overlays: s.overlays,
  look: s.look,
  looks: s.looks,
});

/** This browser's local storage, or null where it is blocked (some private modes throw on access). */
const deviceStore = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** A photo for the maker: its Story post image (the id the render uses), the full photo for the preview and the crop, and the Story crop as the starting crop. */
function toPhoto(a: Asset, story: Variant | null | undefined, variantId?: string): Photo {
  return {
    assetId: a.id,
    variantId: variantId ?? story?.id ?? '',
    name: a.title ?? a.original_name,
    thumbUrl: gridUrl(a),
    originalUrl: a.view_url,
    storyCrop: story ? { x: story.crop_x, y: story.crop_y, w: story.crop_w, h: story.crop_h } : null,
  };
}

/** Song first, then photos or a video, then timing and crop with a live 9:16 picture, then make the file. After that the Reel's own page opens. */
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
  const [note, setNote] = useState<string | null>(null);
  const [slide, setSlide] = useState<SlideshowResult | null>(null);
  const [trim, setTrim] = useState<TrimResult | null>(null);
  const [videoBeat, setVideoBeat] = useState<BeatBody | null>(null);
  /** Overlays of a video Reel. For photos they ride in the Timing step's result (`slide.overlays`). */
  const [vOverlays, setVOverlays] = useState<Overlay[]>([]);
  /** The colour look of a video Reel (?look=). For photos it rides in the Timing step's result (`slide.look`). */
  const [vLook, setVLook] = useState<LookName>(() => initialLook(typeof window === 'undefined' ? '' : window.location.search, undefined));
  const [notes, setNotes] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [title, setTitle] = useState('');
  const [songUrl, setSongUrl] = useState<string | null>(null);
  const [initial, setInitial] = useState<SlideshowInitial | null>(null);
  const [opening, setOpening] = useState(false);
  const [beatTry, setBeatTry] = useState(0);
  // The person gave up waiting for the beat (the song it was for), and the song they just removed (for Undo).
  const [beatSkipped, setBeatSkipped] = useState<string | null>(null);
  const [removedTrack, setRemovedTrack] = useState<AudioTrack | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const beatSecs = useElapsedSeconds(beats.state === 'pending');
  const [copyTry, setCopyTry] = useState(0);
  // Counts song picks made by a click, so the Picked panel is scrolled in view for those and not on page load.
  const [pickedAt, setPickedAt] = useState(0);
  const pickedRef = useRef<HTMLDivElement>(null);
  useReveal(pickedRef, pickedAt, { focus: false }); // a keyboard user keeps their place in the song list
  // A new step: the heading is scrolled to and focused, so the person does not land halfway down the next step.
  const headRef = useRef<HTMLHeadingElement>(null);
  const [stepAt, setStepAt] = useState(0);
  useReveal(headRef, stepAt, { block: 'start' });
  // Saving our own copy of the song. The Reel can be made without it, so a failure only warns.
  const [copy, setCopy] = useState<'idle' | 'pending' | 'done' | 'failed'>('idle');
  // The draft on this device (?draft=), a bad link's Not found, a draft to offer back, and the phone editor (no page bars).
  const [draftId, setDraftId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useLookInUrl(vLook, ready && step === 'timing' && kind === 'video');
  const [notFound, setNotFound] = useState<{ what: string; id: string; note?: string; back: string; backLabel: string } | null>(null);
  const [resume, setResume] = useState<[string, ReelDraft] | null>(null);
  const [editorOn, setEditorOn] = useState(false);
  const pushed = useRef(0);
  // When the step or screen last changed, so a double click on Next (same place each time) does not skip a step.
  const lastMove = useRef(0);
  const serverPush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepRef = useRef<Step>('music');
  stepRef.current = step;
  // The photo step has its own small screens (how / auto / manual / review), kept in the address as ?pick=.
  const [pane, setPane] = useState<Pane>('how');
  const paneRef = useRef<Pane>('how');
  paneRef.current = pane;
  const picksRef = useRef(0);
  picksRef.current = pickedPhotos.length;
  // The hand picks that the last "Use" of a suggested set replaced, for Undo on the review screen.
  const [replaced, setReplaced] = useState<Asset[] | null>(null);
  const haveRef = useRef({ kind, photosReady: photos.length >= MIN_PHOTOS, hasVideo: pickedVideo.length > 0 });
  haveRef.current = { kind, photosReady: photos.length >= MIN_PHOTOS, hasVideo: pickedVideo.length > 0 };

  /** Open a step. 'push' adds a history entry, so the browser's Back (and the Android back gesture) goes to the step before. */
  const goTo = useCallback((s: Step, mode: 'push' | 'replace' = 'push', want?: Pane | null) => {
    lastMove.current = Date.now();
    const changed = s !== stepRef.current;
    if (mode === 'push' && changed) pushed.current += 1;
    const p = s === 'media' ? reachablePane(want ?? defaultPane(picksRef.current), picksRef.current) : null;
    if (p) setPane(p);
    setStep(s);
    setStepAt((n) => n + 1);
    setParams({ step: s, pick: p, ...(changed ? { panel: null, overlay: null } : {}) }, mode);
  }, []);
  /** Open another screen of the photo step. Going forward pushes a history entry (Back returns); changing course replaces it. */
  const goPane = useCallback((p: Pane, mode: 'push' | 'replace' = 'push') => {
    lastMove.current = Date.now();
    if (mode === 'push' && p !== paneRef.current) pushed.current += 1;
    setPane(p);
    setStepAt((n) => n + 1);
    setParams({ pick: p }, mode);
  }, []);
  /** The song, also kept in the address (?track=), so a reload or a shared link opens it again. */
  const pickTrack = useCallback((t: AudioTrack | null) => {
    setTrack(t);
    setParams({ track: t?.audio_id ?? null });
  }, []);

  const madeRef = useRef<string | null>(null);
  const makingRef = useRef(false);
  const cancelPrep = useRef(false);
  const applyDraft = useCallback((d: ReelDraft) => {
    madeRef.current = d.madeId ?? null;
    setKind(d.kind);
    setTrack(d.track);
    setPickedPhotos(d.pickedPhotos);
    setPickedVideo(d.pickedVideo);
    setPhotos(d.photos);
    setInitial(d.photos.length ? { clips: d.clips, photoMs: d.photoMs, motion: d.motion, fadeMs: d.fadeMs, crops: d.crops, frames: d.frames, overlays: readOverlays(d.overlays), look: readLook(d.look), looks: readPhotoLooks(d.looks) } : null);
    setVOverlays(d.kind === 'video' ? readOverlays(d.overlays) : []);
    setVLook(d.kind === 'video' ? initialLook(window.location.search, readLook(d.look)) : 'none');
    setTitle(d.title);
    setMusicVol(d.musicVol);
    setOrigVol(d.origVol);
    const s = reachableStep(d.step, { kind: d.kind, photosReady: d.photos.length >= MIN_PHOTOS, hasVideo: d.pickedVideo.length > 0 });
    setStep(s);
    const p = s === 'media' ? defaultPane(d.pickedPhotos.length) : null;
    if (p) setPane(p);
    setParams({ step: s, pick: p, track: d.track?.audio_id ?? null, clip: d.clip ?? null, t: d.t != null ? String(d.t) : null });
  }, []);

  // First load: a draft (?draft=), else a song (?track=) and a step (?step=). Then offer back the last draft on this device.
  useEffect(() => {
    const q = window.location.search;
    const did = readParam(q, 'draft');
    if (did) {
      const store = deviceStore();
      const d = store ? loadDraft(store, did) : null;
      if (d) {
        setDraftId(did);
        applyDraft(d);
      } else {
        // Not on this device: the server keeps every draft, so one made on another phone or computer opens here.
        setReady(false);
        api.reelDraft(did).then((r) => {
          const s = asDraft(r.data.state);
          if (!s) throw new ApiError('Broken draft', 404, 'NOT_FOUND');
          setDraftId(did);
          applyDraft(s);
        }).catch(() => setNotFound({ what: 'draft', id: did, note: 'No draft with this ID. It may have been deleted.', back: '/reels/new/', backLabel: 'Start a new Reel' })).finally(() => setReady(true));
        return;
      }
    } else if (!readParam(q, 'from') && !readParam(q, 'photo') && !readParam(q, 'video')) {
      const t = readParam(q, 'track');
      if (t) {
        api.audioTrack(t).then(setTrack).catch((e) => {
          if (e instanceof ApiError && e.status === 404) setNotFound({ what: 'track', id: t, back: '/reels/new/', backLabel: 'Pick another song' });
          else setError(errText(e, 'Could not open that song.'));
        });
      }
      // Without picks only the first two steps can open.
      const s = parseStep(readParam(q, 'step'));
      if (s) goTo(reachableStep(s, { kind: 'slideshow', photosReady: false, hasVideo: false }), 'replace', parsePane(readParam(q, 'pick')));
      const store = deviceStore();
      const last = store ? listDrafts(store)[0] : undefined;
      if (last && draftHasPicks(last[1]) && !last[1].madeId) setResume(last);
    }
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, []);

  // Browser Back and Forward between steps: the step comes from the address.
  useEffect(() => {
    const read = () => {
      const s = parseStep(readParam(window.location.search, 'step')) ?? 'music';
      const ok = reachableStep(s, haveRef.current);
      const p = ok === 'media' ? reachablePane(parsePane(readParam(window.location.search, 'pick')) ?? defaultPane(picksRef.current), picksRef.current) : null;
      if (ok === stepRef.current && (p ?? null) === (ok === 'media' ? paneRef.current : null)) return;
      const before = flowRank(stepRef.current, paneRef.current);
      const after = flowRank(ok, p);
      pushed.current = Math.max(0, pushed.current + (after < before ? -1 : 1));
      setError(null);
      // A step the picks do not allow (Forward after the photos were cleared) falls back to the photo step.
      setStep(ok);
      if (p) setPane(p);
      if (ok !== s || (ok === 'media' && p !== readParam(window.location.search, 'pick'))) setParams({ step: ok, pick: p });
    };
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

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

  useEffect(() => {
    api.audioOffset().then((r) => setOffsetMs(r.offset_ms)).catch(() => setOffsetMs(0));
  }, [api]);

  // After Remove the song the button is gone: put focus on Undo so a keyboard or screen reader user is not dropped.
  useEffect(() => { if (removedTrack && !track) undoRef.current?.focus(); }, [removedTrack, track]);

  // Read the beat of the picked track: start the analysis, then ask every 2 s for up to 90 s.
  const trackId = track?.audio_id ?? null;
  useEffect(() => {
    if (!trackId) {
      return setBeats({ state: 'idle' });
    }
    if (beatSkipped === trackId) return setBeats({ state: 'failed', error: BEAT_SKIPPED });
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t0 = Date.now();
    setBeats({ state: 'pending' });
    let shown = false;
    const poll = async () => {
      try {
        const a = await api.audioBeats(trackId);
        if (!live) return;
        // The grid is shown once. Later answers only let the server save the second finder's number; the screen is not redrawn.
        if (shown) {
          if (secondPending(a, Date.now() - t0)) timer = setTimeout(poll, SECOND_POLL_MS);
          return;
        }
        const next = beatsStep(a, Date.now() - t0);
        if (next === 'ready') {
          shown = true;
          setBeats({ state: 'ready', grid: a as BeatGridData });
          if (secondPending(a, Date.now() - t0)) timer = setTimeout(poll, SECOND_POLL_MS);
        }
        else if (next === 'failed') setBeats({ state: 'failed', error: (a as { error: string }).error });
        else if (next === 'timeout') setBeats({ state: 'failed', error: 'Reading the beat took too long.' });
        else timer = setTimeout(poll, BEATS_POLL_MS);
      } catch (e) {
        if (live && !shown) setBeats({ state: 'failed', error: errText(e, 'Could not read the beat.') });
      }
    };
    api.analyzeAudio(trackId).then(() => {
      if (live) void poll();
    }).catch((e) => live && setBeats({ state: 'failed', error: errText(e, 'Could not start reading the beat.') }));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, trackId, beatTry, beatSkipped]);

  // Keep our own copy of the song for the one-file preview. Best effort: the Reel is made without it, only the music preview file is skipped. Its own retry.
  useEffect(() => {
    if (!trackId) return setCopy('idle');
    let live = true;
    setCopy('pending');
    api.copyAudio(trackId).then(() => live && setCopy('done')).catch(() => live && setCopy('failed'));
    return () => {
      live = false;
    };
  }, [api, trackId, copyTry]);

  const grid = beats.state === 'ready' ? beats.grid : null;
  // "Mood style": the song's mood sets the pace (style, cut rate and how many photos). ON by default, for pacing only: the mood label
  // still reads "unchecked". When the mood is not known the pace follows the tempo alone. A person can switch it off.
  const [moodOn, setMoodOn] = useState(true);
  const moodStyle = useMemo(() => (grid ? pacingFor(grid) : null), [grid]);
  const appliedMood = moodOn ? moodStyle : null;

  // A speed plan belongs to one song, one start offset and one video. The page keeps it while the person moves between steps
  // (it used to be dropped when the Timing step closed, so the Reel was made with the plain trim and no speed changes).
  const videoId = pickedVideo[0]?.id ?? null;
  useEffect(() => setVideoBeat(null), [trackId, videoId, offsetMs, grid]);

  const onSlide = useCallback((r: SlideshowResult) => setSlide(r), []);

  // The selected photo and playhead live in the address (?clip= and ?t=). A change there re-saves the draft, so another device opens the same spot.
  const [viewKey, setViewKey] = useState('');
  useEffect(() => {
    const read = () => { const v = parseView(window.location.search); setViewKey(`${v.clip ?? ''}|${v.t ?? ''}`); };
    read();
    window.addEventListener(URL_EVENT, read);
    return () => window.removeEventListener(URL_EVENT, read);
  }, []);

  // Autosave: every change is kept on this device under ?draft=, so Back, a reload or a lost sign-in never loses the picks.
  useEffect(() => {
    if (!ready || notFound) return;
    const d: ReelDraft = {
      v: 1,
      savedAt: Date.now(),
      step,
      kind,
      track,
      pickedPhotos,
      pickedVideo,
      // The timing step reports photos in play order; until then the prepared order.
      photos: slide?.photos.length ? slide.photos : photos,
      // Before the timing step reports (just after a restore), keep what the draft had.
      ...(slide ? slideToInitial(slide) : { clips: initial?.clips ?? null, photoMs: initial?.photoMs ?? null, motion: initial?.motion ?? 'zoom_in', fadeMs: initial?.fadeMs ?? 0, crops: initial?.crops ?? {}, frames: initial?.frames ?? {}, overlays: initial?.overlays ?? [], look: initial?.look ?? 'none', looks: initial?.looks ?? {} }),
      ...(kind === 'video' ? { overlays: vOverlays, look: vLook } : {}),
      title,
      musicVol,
      origVol,
      ...(madeRef.current ? { madeId: madeRef.current } : {}),
      ...(step === 'timing' ? (() => { const v = parseView(window.location.search); return { ...(v.clip ? { clip: v.clip } : {}), ...(v.t != null ? { t: v.t } : {}) }; })() : {}),
    };
    if (!draftHasPicks(d)) return;
    const t = setTimeout(() => {
      const id = draftId ?? newDraftId();
      const store = deviceStore();
      // Also on the server, a little later, so the draft shows on every device. A failure is silent: the device copy is the safe one.
      if (serverPush.current) clearTimeout(serverPush.current);
      serverPush.current = setTimeout(() => void api.saveReelDraft(id, d).catch(() => undefined), 2000);
      if (!store || !saveDraft(store, id, d)) return; // private mode or storage full: the maker still works, only without autosave
      if (!draftId) {
        setDraftId(id);
        setParams({ draft: id });
        setResume(null);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [ready, notFound, step, kind, track, pickedPhotos, pickedVideo, photos, slide, initial, title, musicVol, origVol, draftId, api, viewKey, vOverlays, vLook]);

  // Leaving the Timing step (Back, or on to Make) closes the timeline. Keep its cuts, order, motion and crops, so coming back shows them again.
  useEffect(() => {
    if (step === 'timing' || kind !== 'slideshow' || !slide?.photos.length) return;
    setPhotos(slide.photos);
    setInitial(slideToInitial(slide));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the step changes
  }, [step]);

  // Phone editor (Timing step with photos): the page bars go and the editor fills the screen.
  const editor = editorOn && step === 'timing' && kind === 'slideshow';
  useEffect(() => {
    setEditorMode(editor);
    return () => setEditorMode(false);
  }, [editor]);
  // A speed plan picks its own part of the video and the Reel is made from the plan alone, so a trim moved after the plan was made
  // would be thrown away without a word. Drop the plan instead and say so; "Suggest speed changes" makes a new one.
  const lastTrim = useRef<TrimResult | null>(null);
  const hasPlan = useRef(false);
  hasPlan.current = !!videoBeat;
  const [planDropped, setPlanDropped] = useState(false);
  const [stageHost, setStageHost] = useState<HTMLDivElement | null>(null);
  const onTrim = useCallback((r: TrimResult) => {
    if (trimEdited(lastTrim.current, r) && hasPlan.current) {
      setVideoBeat(null);
      setPlanDropped(true);
    }
    lastTrim.current = r.durationMs == null ? null : r;
    setTrim(r);
  }, []);
  useEffect(() => {
    if (videoBeat) setPlanDropped(false);
  }, [videoBeat]);

  // A song preview link lasts about 1.5 days, so ask for a fresh one when a song is picked.
  useEffect(() => {
    if (!trackId) return setSongUrl(null);
    let live = true;
    setSongUrl(track?.preview_url ?? null);
    api.audioTrack(trackId).then((t) => live && setSongUrl(t.preview_url)).catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new song needs a new link
  }, [api, trackId]);

  // /reels/new/?from=ID: open a finished photo Reel's plan (photos, cuts, song, crops). Making it again creates a new Reel; the old one stays.
  useEffect(() => {
    const from = new URLSearchParams(window.location.search).get('from');
    if (!from) return;
    let live = true;
    setOpening(true);
    (async () => {
      try {
        const re = parseReopen((await api.reel(from)).data);
        if (!re) throw new Error('This Reel cannot be opened in the maker. Only photo Reels can be edited.');
        const out: Photo[] = [];
        const assets: Asset[] = [];
        for (const vid of re.variantIds) {
          const assetId = assetIdFromKey((await api.variantViewUrl(vid)).storage_key);
          if (!assetId) throw new Error('Could not find the photo of one of the cuts. Is it still in the Library?');
          const a = await api.asset(assetId);
          const story = (await api.variants(assetId)).data.find((v) => v.preset === 'story');
          out.push(toPhoto(a, story ?? null, vid));
          assets.push(a);
        }
        let song: AudioTrack | null = null;
        if (re.audioId) song = await api.audioTrack(re.audioId).catch(() => null);
        if (!live) return;
        setKind('slideshow');
        setPickedPhotos(assets);
        setPhotos(out);
        setInitial({ clips: re.clips, photoMs: re.photoMs, motion: re.motion, fadeMs: re.fadeMs, crops: re.crops, frames: re.frames, look: re.look, looks: re.looks, overlays: re.overlays });
        setTrack(song);
        if (re.audioId && !song) setError('The song of this Reel could not be found, so the cuts are set by seconds per photo.');
        goTo('timing', 'replace');
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setNotFound({ what: 'Reel', id: from, back: '/reels/', backLabel: 'Back to Reels' });
        else setError(errText(e, e instanceof Error ? e.message : 'Could not open that Reel.'));
      } finally {
        if (live) setOpening(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [api]);

  /** Each photo needs a complete Story (1080x1920) post image. Make it when it is missing. */
  async function preparePhotos() {
    setError(null);
    cancelPrep.current = false;
    // Same picks as before (Back to look, then Next): keep the cuts and crops already made.
    const act = prepareAction(photos.map((p) => p.assetId), pickedPhotos.map((a) => a.id));
    if (act === 'keep') return goTo('timing');
    if (act === 'reorder') {
      // New order on Review: the same prepared photos in that order. Cuts and crops follow the old order, so they start again.
      setPhotos(pickedPhotos.map((a) => photos.find((p) => p.assetId === a.id) as Photo));
      setInitial(null);
      setSlide(null);
      goTo('timing');
      setNote('You changed the order, so the cuts on the Timing step start again.');
      return;
    }
    const out: Photo[] = [];
    try {
      for (let i = 0; i < pickedPhotos.length; i++) {
        const a = pickedPhotos[i];
        if (cancelPrep.current) return; // Cancel pressed: stop here, the picks are kept
        setPrep(`Preparing photo ${i + 1} of ${pickedPhotos.length}…`);
        let list = (await api.variants(a.id)).data;
        if (!list.some((v) => v.preset === 'story')) list = (await api.autoVariants(a.id)).data;
        const story = list.find((v) => v.preset === 'story');
        if (!story || story.status !== 'complete') throw new Error(`“${a.title ?? a.original_name}” is still being prepared. Try again in a moment.`);
        out.push(toPhoto(a, story));
      }
      if (cancelPrep.current) return; // Cancel on the last photo
      setPhotos(out);
      setInitial(null);
      setSlide(null);
      goTo('timing');
      setNote(photos.length ? 'You changed the photos, so the cuts on the Timing step start again.' : null);
    } catch (e) {
      setError(e instanceof ApiError ? (e.status === 422 ? 'Only photos approved by moderation can be used.' : e.message) : e instanceof Error ? e.message : 'Could not prepare the photos.');
    } finally {
      setPrep(null);
    }
  }

  // A video has no screens of its own: it is the picker. Photos: the screen in the address, but Review needs a photo.
  const shownPane: Pane = kind === 'video' ? 'manual' : reachablePane(pane, pickedPhotos.length);
  const editPicks = (next: Asset[]) => {
    setReplaced(null);
    setPickedPhotos(next);
    // The last photo removed on Review: show the question again and keep the address in step.
    if (next.length === 0 && paneRef.current === 'review') goPane('how', 'replace');
  };

  const useSuggested = (assets: Asset[]) => {
    setReplaced(pickedPhotos.length ? pickedPhotos : null);
    setPickedPhotos(assets);
    goPane('review');
  };

  function next() {
    if (Date.now() - lastMove.current < 400) return; // a double click on Next must not skip a step
    setError(null);
    setNote(null);
    if (step === 'music') return goTo('media');
    if (step === 'media') {
      if (kind === 'video') return pickedVideo.length ? (setTrim(null), goTo('timing')) : setError('Pick a video first.');
      const n = nextOnMedia(shownPane, pickedPhotos.length, MIN_PHOTOS);
      if (n.action === 'review') return goPane('review');
      return n.action === 'prepare' ? void preparePhotos() : setError(mediaReason(shownPane, pickedPhotos.length, MIN_PHOTOS) ?? `Pick at least ${MIN_PHOTOS} photos.`);
    }
    if (step === 'timing') goTo('render');
  }

  /** Back: the browser's own Back when this page added the entry (so both buttons agree), else the step before. */
  function back() {
    setError(null);
    if (pushed.current > 0) return window.history.back();
    // On a later screen of the photo step: one screen back, not a whole step.
    if (step === 'media' && kind === 'slideshow' && shownPane !== 'how') return goPane('how', 'replace');
    const i = STEP_ORDER.indexOf(step);
    if (i > 0) goTo(STEP_ORDER[i - 1], 'replace');
  }

  // With a video beat plan the plan sets the section and the length, so only the crop has to be valid.
  const videoLen = videoBeat ? (videoBeat.plan as { total_ms: number }).total_ms : trim ? trim.endMs - trim.startMs : 0;
  const timingOk = kind === 'video' ? !!trim?.crop && (videoBeat ? !hasPlanErrors(videoBeat.plan) : trim.problems.length === 0) : !!slide && slide.problems.length === 0;
  const beatMode = kind === 'video' ? !!videoBeat : !!slide?.beat;
  const plainNote = track && !grid && beats.state === 'failed' ? (beats.error === BEAT_SKIPPED ? 'You skipped reading the beat.' : `Plain timing is used because the beat could not be read (${beats.error}).`) : track && !grid && beats.state === 'pending' ? 'The beat is still being read.' : null;

  async function startRender() {
    if (makingRef.current) return; // a double tap sends one request
    makingRef.current = true;
    let went = false;
    setError(null);
    setStarting(true);
    setNotes([]);
    try {
      const meta = reelMeta(title, track);
      let body: ReelCreate | null = null;
      if (kind === 'video' && trim?.crop && pickedVideo[0]) {
        body = videoReelBody(pickedVideo[0].id, trim.crop, trim, videoBeat);
      } else if (kind === 'slideshow' && slide?.beat) {
        // The plan is re-checked here so a problem shows in plain words before anything is rendered. The server checks it again.
        const checked = await api.checkPlan(slide.beat);
        if (checked.errors.length) return setError(checked.errors[0].message);
        setNotes(planMessages({ errors: [], warnings: checked.warnings }));
        body = { kind: 'slideshow', beat: { request: slide.beat.request, plan: checked }, ...(Object.keys(slide.crops).length ? { crops: slide.crops } : {}) };
      } else if (slide) body = slideshowSpec(slide.photos, slide.photoMs, slide.motion, slide.fadeMs, slide.crops, slide.frames);
      if (!body) return setError('Nothing to make yet.');
      const ovl = kind === 'video' ? vOverlays : slide?.overlays ?? [];
      const bad = overlayProblems(ovl);
      if (bad.length) return setError(bad[0]);
      const lengthMs = kind === 'video' ? videoLen : slide?.beat ? (slide.beat.plan as { total_ms: number }).total_ms : slide?.totalMs ?? 0;
      body = withOverlays(body, ovl, lengthMs);
      body = withLook(body, kind === 'video' ? vLook : slide?.look ?? 'none', kind === 'video' ? {} : slide?.looks, slide?.photos.map((p) => p.variantId));
      const made = (await api.createReel({ ...body, meta })).data;
      // Back from the Reel's page still finds the maker as it was; the draft is no longer offered as unfinished.
      const store = deviceStore();
      const kept = draftId && store ? loadDraft(store, draftId) : null;
      madeRef.current = made.id;
      if (kept && store && draftId) saveDraft(store, draftId, { ...kept, madeId: made.id });
      // The Reel's page shows the progress and the finished file.
      went = true; // stays busy until the page changes: router.push returns at once, and a second tap would make a second Reel
      router.push(`/reels/view/?id=${encodeURIComponent(made.id)}${returnQuery(parseReturn(window.location.search))}`); // keeps ?campaign=&post= when the maker was opened from a post
    } catch (e) {
      setError(errText(e, 'Could not start making the Reel.'));
    } finally {
      if (!went) {
        makingRef.current = false;
        setStarting(false);
      }
    }
  }

  const idx = STEPS.findIndex((s) => s.id === step);

  if (notFound) {
    return (
      <main className={PAGE_SHELL}>
        <h1 className="text-xl font-semibold">Make a Reel</h1>
        <NotFound what={notFound.what} id={notFound.id} backHref={notFound.back} backLabel={notFound.backLabel} />
        {notFound.note && <p className="mx-auto max-w-md text-sm text-neutral-700 dark:text-neutral-300">{notFound.note}</p>}
      </main>
    );
  }

  const mediaNext = nextOnMedia(shownPane, pickedPhotos.length, MIN_PHOTOS);
  const photoStep = step === 'media' && kind === 'slideshow';
  const nextLabel = step === 'music' && !track ? 'Skip music' : photoStep ? mediaNext.label : 'Next';
  const mediaReady = kind === 'video' ? pickedVideo.length > 0 : mediaNext.action !== 'none';
  const nextDisabled = !!prep || opening || (step === 'timing' && !timingOk) || (step === 'media' && !mediaReady);
  const nextReason = firstReason([[opening, 'Opening your Reel…'], [step === 'media' && !mediaReady, kind === 'video' ? 'Pick a video to go on.' : mediaReason(shownPane, pickedPhotos.length, MIN_PHOTOS) ?? ''], [step === 'timing' && !timingOk && beats.state === 'pending', 'Wait for the beat to be read, or skip it.'], [step === 'timing' && !timingOk && kind === 'video' && !trim?.crop, 'Set the part of the video to use.'], [step === 'timing' && !timingOk, 'Fix the timing problems above to go on.']]);

  return (
    <main className={editor ? `${PAGE_SHELL_BASE} gap-2 px-4 pb-2` : PAGE_SHELL_FILL}>
      {editor ? (
        // Phone editor: one top bar instead of the title, the step list, the Back/Next row and the tab bar.
        <div className="sticky top-0 z-20 -mx-4 flex min-h-14 items-center justify-between gap-2 border-b border-neutral-200 bg-white px-2 pt-[env(safe-area-inset-top)] dark:border-neutral-800 dark:bg-neutral-950">
          <button type="button" className={secondary} disabled={!!prep || starting} onClick={back}>
            <span aria-hidden>‹ </span>Back
          </button>
          <h1 className="min-w-0 truncate text-base font-semibold">
            Timing <span className="font-normal text-neutral-600 dark:text-neutral-400">· step 3 of 4</span>
          </h1>
          <button type="button" className={primary} disabled={nextDisabled} aria-describedby={nextDisabled && nextReason ? 'editor-next-reason' : undefined} onClick={next}>{nextLabel}</button>
          {/* Floats under the bar, so the editor keeps its height. */}
          {nextDisabled && nextReason && <p id="editor-next-reason" className="pointer-events-none absolute inset-x-0 top-full z-20 bg-white/95 px-3 py-1 text-right text-xs text-neutral-700 dark:bg-neutral-950/95 dark:text-neutral-300">{nextReason}</p>}
        </div>
      ) : (
        <>
          <h1 ref={headRef} className={`text-xl font-semibold ${REVEAL_MARGIN}`}>Make a Reel</h1>
          <ol className="flex flex-wrap gap-1" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s.id}>
                <button type="button" aria-current={i === idx ? 'step' : undefined} disabled={i > idx} onClick={() => goTo(s.id)} className={`min-h-11 rounded-lg px-3 text-sm font-medium ${i === idx ? 'bg-brand text-white' : 'border border-neutral-300 disabled:opacity-40 dark:border-neutral-700'}`}>
                  {s.label}
                </button>
              </li>
            ))}
          </ol>
          {resume && !draftId && (
            <div role="region" aria-label="Unfinished Reel" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500 p-3 text-sm">
              <span className="min-w-0 flex-1">You have an unfinished Reel on this device, saved {savedAgo(resume[1].savedAt)}.</span>
              <button type="button" className={primary} onClick={() => { setDraftId(resume[0]); applyDraft(resume[1]); setParams({ draft: resume[0] }); setResume(null); }}>Resume</button>
              <button type="button" className={secondary} onClick={() => setResume(null)}>Start new</button>
            </div>
          )}
          {draftId && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
              <span>Saved on this device as you go.</span>
              <CopyLink params={{ step, track: track?.audio_id, draft: draftId }} />
              <span>The song and step open anywhere; the photos and crops only on this device.</span>
            </div>
          )}
        </>
      )}

      <Wait active={opening} message="Opening your Reel" usually="This takes a few seconds." scroll={false} />
      {step === 'timing' && note && <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{note}</p>}
      {step !== 'render' && <Wait active={false} message="" error={error} />}

      {step === 'music' && (
        <>
          <p className="text-sm text-neutral-700 dark:text-neutral-300">Start with a song. The cuts will land on its beat. You can also skip music.</p>
          {ready && <MusicPicker selectedId={trackId} onPick={(t) => { pickTrack(t); if (t) { setPickedAt((n) => n + 1); setRemovedTrack(null); } }} initial={musicFromSearch(window.location.search)} onState={({ q, filter }) => setParams({ q: q || null, mood: filter.mood, band: filter.band }, 'replace')} />}
          {!track && removedTrack && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-neutral-300 p-3 text-sm dark:border-neutral-700">
              <span className="min-w-0 flex-1">Song removed: {trackLabel(removedTrack)}.</span>
              <button ref={undoRef} type="button" className={secondary} onClick={() => { pickTrack(removedTrack); setRemovedTrack(null); }}>Undo</button>
            </div>
          )}
          {track && (
            <div ref={pickedRef} className={`grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700 ${REVEAL_MARGIN}`}>
              <p className="text-sm font-medium">Picked: {trackLabel(track)}</p>
              <Wait active={beats.state === 'pending'} message={`Finding the beats (${beatSecs} s)`} usually="About 15-20 s. You can keep choosing meanwhile." error={beats.state === 'failed' ? beatFailText(beats.error) : null} onRetry={() => { setBeatSkipped(null); setBeatTry((n) => n + 1); }} />
              {beats.state === 'pending' && <button type="button" className={`${secondary} justify-self-start`} onClick={() => trackId && setBeatSkipped(trackId)}>Skip the beats</button>}
              {beats.state === 'ready' && <p role="status" className="text-sm">{`Beat found: ${gridSummary(beats.grid)}.`}</p>}
              {moodStyle && (
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" checked={moodOn} onChange={(e) => setMoodOn(e.target.checked)} className="size-6" />
                  <span>
                    Pace from the song: {STYLE_LABEL[moodStyle.style]} style, {paceText(moodStyle.style, moodStyle.bpm)}.{' '}
                    {moodStyle.mood ? `The mood reads ${MOOD_LABEL[moodStyle.mood]} (unchecked).` : `The mood is not known, so the pace follows the tempo (${Math.round(moodStyle.bpm)} BPM).`}{' '}
                    It sets the cut rate and the number of photos, nothing else. Untick it to set them yourself.
                  </span>
                </label>
              )}
              <Wait active={copy === 'pending' && beats.state !== 'pending'} message="Saving the song for the preview" usually="A few seconds." error={copy === 'failed' ? 'The song could not be saved, so the finished Reel page has no one-file preview with music. The Reel itself is not affected.' : null} onRetry={() => setCopyTry((n) => n + 1)} scroll={false} />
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
              <button type="button" className={`${secondary} justify-self-start`} onClick={() => { setRemovedTrack(track); pickTrack(null); }}>Remove the song</button>
            </div>
          )}
        </>
      )}

      {step === 'media' && (
        <>
          {(kind === 'video' || shownPane === 'how') && (
            <ReelPickHow kind={kind} onKind={setKind} picked={pickedPhotos.length} onAuto={() => goPane('auto')} onManual={() => goPane('manual')} onReview={() => goPane('review')} />
          )}
          {kind === 'video' && <ReelMediaPicker key="v" mode="video" selected={pickedVideo} onChange={setPickedVideo} />}
          {kind === 'slideshow' && shownPane === 'auto' && (
            <>
              <h2 className="text-base font-semibold">Pick for me</h2>
              <ReelSuggest onUse={useSuggested} current={pickedPhotos} pace={appliedMood ? { style: appliedMood.style, bpm: appliedMood.bpm, lengthMs: sizingLengthMs(track?.duration_ms) } : null} lengthMs={sizingLengthMs(track?.duration_ms)} />
            </>
          )}
          {kind === 'slideshow' && shownPane === 'manual' && (
            <>
              <h2 className="text-base font-semibold">Choose photos</h2>
              <ReelMediaPicker key="p" mode="photo" selected={pickedPhotos} onChange={editPicks} />
            </>
          )}
          {kind === 'slideshow' && shownPane === 'review' && (
            <ReelPickedStrip selected={pickedPhotos} onChange={editPicks} onAddMore={() => goPane('manual')} onPickAgain={() => goPane('auto')} replaced={replaced?.length} onUndo={() => { if (replaced) setPickedPhotos(replaced); setReplaced(null); }} />
          )}
        </>
      )}

      {step === 'timing' && kind === 'slideshow' && (
        <>
          {!grid && <p className="text-sm text-neutral-700 dark:text-neutral-300">{track ? 'No beat data for this song, so set seconds per photo.' : 'No song picked: set seconds per photo.'}</p>}
          <Wait active={beats.state === 'pending'} message="Still finding the beats" usually="About 15-20 s." />
          {beats.state !== 'pending' && (
            <SlideshowTimeline key={`${trackId}-${grid ? 'g' : 'f'}-${photos.map((p) => p.variantId).join(',')}`} photos={photos} grid={grid} offsetMs={offsetMs} songUrl={songUrl} volume={musicVol / 100} initial={initial} onResult={onSlide} onEditorMode={setEditorOn} moodStyle={appliedMood} />
          )}
          {grid && offsetMs === 0 && !editor && <p className="text-xs text-neutral-600 dark:text-neutral-400">Instagram start not yet checked. Timing may be off by a fraction of a second.</p>}
        </>
      )}

      {step === 'timing' && kind === 'video' && pickedVideo[0] && (
        <LookProvider look={vLook}>
        <VideoOverlays initial={vOverlays} totalMs={videoLen} onCommit={setVOverlays}>
          <ReelTrim asset={pickedVideo[0]} onResult={onTrim} songUrl={songUrl} songOffsetMs={offsetMs} volume={musicVol / 100} planned={!!videoBeat} stageRef={setStageHost} />
          <LookRow look={vLook} onLook={setVLook} />
          {planDropped && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">You moved the trim, so the speed changes were removed (a speed plan picks its own part of the video). Your trim is used now. Press Suggest speed changes to make a new plan.</p>}
          {grid && trim?.durationMs ? <VideoBeatPlan grid={grid} offsetMs={offsetMs} durationMs={trim.durationMs} value={videoBeat} onPlan={setVideoBeat} videoUrl={pickedVideo[0].view_url ?? null} crop={trim.crop} songUrl={songUrl} volume={musicVol / 100} moodStyle={appliedMood?.style ?? null} into={stageHost} /> : null}
        </VideoOverlays>
        </LookProvider>
      )}

      {step === 'render' && (
        <section aria-label="Make the Reel" className="grid gap-3">
          <p className="text-sm">
            {kind === 'video' ? 'One video' : `${slide?.photos.length ?? 0} photos`}, {(((kind === 'video' ? (videoBeat ? (videoBeat.plan as { total_ms: number }).total_ms : trim ? trim.endMs - trim.startMs : 0) : slide?.totalMs) ?? 0) / 1000).toFixed(1)} s{track ? `, music: ${trackLabel(track)}` : ', no music'}.
            {kind === 'slideshow' && slide && Object.keys(slide.crops).length > 0 ? ` ${Object.keys(slide.crops).length} custom crop${Object.keys(slide.crops).length === 1 ? '' : 's'}.` : ''}
          </p>
          {beatMode && <p className="text-sm">{kind === 'video' ? 'Speed changes follow the beat.' : 'Cuts land on the beat.'}</p>}
          {plainNote && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{plainNote} The Reel is made with plain timing: {kind === 'video' ? 'your trim' : 'seconds per photo'}, no cuts on the beat.</p>}
          {notes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-900 dark:text-amber-100">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          <label className="grid max-w-md gap-1 text-sm">
            Name (optional)
            <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
          </label>
          {track && <p className="text-xs text-neutral-600 dark:text-neutral-400">The music is added by Instagram when you post. Facebook gets no Meta music.</p>}
          <Wait active={starting} message="Sending your Reel to be made" usually="Its page opens next." />
          <Wait active={false} message="" error={error ? `${error} Nothing was made. Your choices are kept.` : null} onRetry={() => void startRender()} />
        </section>
      )}

      {/* Stays in view above the phone's bottom tabs (their height includes the home-bar inset), so Back and Next never need a scroll. */}
      {!editor && (
        <ActionBar
          back={{ onClick: back, disabled: idx === 0 || !!prep || starting }}
          primary={step === 'render' ? makePrimary({ starting, timingOk, onMake: () => void startRender() }) : { label: nextLabel, onClick: next, busy: !!prep, busyLabel: 'Preparing photos…', disabled: nextDisabled, reason: nextReason }}
        >
          <Wait active={!!prep} message={prep ?? ''} usually="New photos take longer the first time." />
          {prep && <button type="button" className={`${secondary} justify-self-start`} onClick={() => { cancelPrep.current = true; }}>Cancel</button>}
        </ActionBar>
      )}
    </main>
  );
}
