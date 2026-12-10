'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../Shell';
import MusicPicker from '../MusicPicker';
import { SyncedPlayer } from '../ReelDetail';
import { Alert, primary, secondary } from '../ui';
import { ApiError, type AudioTrack, type ReelRender, type ReelViewUrl } from '../../lib/api';
import { objErrorText, type Item } from '../../lib/objectives';
import { PREVIEW_NOTE, checkText, clampVolume, reelMusicBody, reelVolumeBody, renderMusicDiffers, savedTrackLabel, type MusicCheck } from '../../lib/reelMusic';
import { trackLabel } from '../../lib/reels';
import { useObjApi } from './useObjApi';

/**
 * The music of a Reel post: the saved track and volumes, a way to change them, a preview that plays the track over the
 * silent video, and a check that asks Instagram to accept it. Nothing here posts anything.
 */
export default function ReelMusic({ objectiveId, item, editable, isAdmin, onSaved }: { objectiveId: string; item: Item; editable: boolean; isAdmin: boolean; onSaved: () => void }) {
  const api = useApi();
  const obj = useObjApi();
  const reel = item.reel;
  const [render, setRender] = useState<ReelRender | null>(null);
  const [view, setView] = useState<ReelViewUrl | null>(null);
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [trackError, setTrackError] = useState(false);
  const [offsetMs, setOffsetMs] = useState(0);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [music, setMusic] = useState(100);
  const [video, setVideo] = useState(100);
  const [check, setCheck] = useState<{ state: 'idle' | 'running' | 'done' | 'error'; result?: MusicCheck; message?: string }>({ state: 'idle' });
  const renderId = reel?.render_id;
  const audioId = reel?.audio_id ?? null;

  useEffect(() => {
    setMusic(reel?.audio_volume ?? 100);
    setVideo(reel?.video_volume ?? 100);
    setCheck({ state: 'idle' });
  }, [reel?.audio_id, reel?.audio_volume, reel?.video_volume]);

  // The render (does it have a track?) and its silent video.
  useEffect(() => {
    if (!renderId) return;
    let live = true;
    api.reel(renderId).then((r) => live && setRender(r.data)).catch(() => live && setRender(null));
    api.reelViewUrl(renderId).then((v) => live && setView(v)).catch(() => live && setView(null));
    api.audioOffset().then((r) => live && setOffsetMs(r.offset_ms)).catch(() => undefined);
    return () => { live = false; };
  }, [api, renderId]);

  // The track, fresh from the Publisher: Meta's preview link lasts about 1.5 days and is never saved.
  useEffect(() => {
    setTrack(null);
    setTrackError(false);
    if (!audioId) return;
    let live = true;
    api.audioTrack(audioId).then((t) => live && setTrack(t)).catch(() => live && setTrackError(true));
    return () => { live = false; };
  }, [api, audioId]);

  const save = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await obj.putReel(objectiveId, item.id, body);
      setPicking(false);
      onSaved();
    } catch (e) {
      setError(objErrorText(e, 'Could not save the music.'));
    } finally {
      setBusy(false);
    }
  }, [obj, objectiveId, item.id, onSaved]);

  async function runCheck() {
    setCheck({ state: 'running' });
    try {
      setCheck({ state: 'done', result: await obj.musicCheck(objectiveId, item.id) });
    } catch (e) {
      setCheck({ state: 'error', message: objErrorText(e, 'The check did not finish. Nothing was posted.') });
    }
  }

  if (!reel) return null;
  const saved = savedTrackLabel(reel);
  const volumesChanged = !!audioId && (music !== (reel.audio_volume ?? 100) || video !== (reel.video_volume ?? 100));
  const canUseRender = editable && renderMusicDiffers(reel, render);
  const noPreview = !!audioId && (trackError || (track !== null && !track.preview_url));

  return (
    <section aria-label="Music" className="grid max-w-sm gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h4 className="font-semibold">Music</h4>
      {saved ? (
        <p className="text-sm"><span aria-hidden>♪ </span><strong>{saved}</strong>{track?.duration_ms ? ` · ${Math.round(track.duration_ms / 1000)} s` : ''}</p>
      ) : (
        <p className="text-sm">No music is saved on this post. It posts the video with its own sound.</p>
      )}

      {audioId && (
        <div className="grid gap-2 text-sm">
          <label className="grid gap-1">Music volume: {music}
            <input type="range" min={1} max={100} step={1} value={music} disabled={!editable || busy} onChange={(e) => setMusic(clampVolume(Number(e.target.value)))} className="h-11 w-full" />
          </label>
          <label className="grid gap-1">Video sound volume: {video}
            <input type="range" min={1} max={100} step={1} value={video} disabled={!editable || busy} onChange={(e) => setVideo(clampVolume(Number(e.target.value)))} className="h-11 w-full" />
          </label>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">The video file has no sound of its own, so only the music volume changes what you hear here.</p>
          {volumesChanged && <button type="button" disabled={busy} onClick={() => void save(reelVolumeBody(reel, music, video))} className={`${primary} self-start`}>Save volumes</button>}
        </div>
      )}

      {canUseRender && (
        <div className="grid gap-1 text-sm">
          <p>The Reel was made with <strong>{trackLabel({ title: render?.audio_title ?? null, artist: render?.audio_artist ?? null })}</strong>.</p>
          <button type="button" disabled={busy} onClick={() => void save(reelMusicBody(reel, { renderTrack: true }))} className={`${secondary} self-start`}>Use the Reel&apos;s music</button>
        </div>
      )}

      {editable && !picking && <button type="button" disabled={busy} onClick={() => setPicking(true)} className={`${secondary} self-start`}>{audioId ? 'Choose another track' : 'Choose a track'}</button>}
      {editable && picking && (
        <div className="grid gap-2">
          <MusicPicker selectedId={audioId} onPick={(t) => void save(reelMusicBody(reel, { track: t, audio_volume: music, video_volume: video }))} />
          <button type="button" disabled={busy} onClick={() => setPicking(false)} className={`${secondary} self-start`}>Cancel</button>
        </div>
      )}
      {!editable && <p className="text-xs text-neutral-600 dark:text-neutral-400">Music can be changed while the post is a draft.</p>}
      {error && <Alert>{error}</Alert>}

      {audioId && view && (
        <details className="grid gap-2">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium underline">Preview with the music</summary>
          <SyncedPlayer view={view} track={track} offsetMs={offsetMs} lengthSec={render?.duration_ms ? render.duration_ms / 1000 : null} volume={music} />
          <p className="text-xs">{PREVIEW_NOTE}</p>
          {noPreview && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">Meta gave no preview sound for this track right now, so the preview plays the video only. The music is still saved and Instagram adds it when it posts.</p>}
          <p className="text-xs text-neutral-600 dark:text-neutral-400">On an iPhone the music volume slider does not change the preview. It still changes the post.</p>
        </details>
      )}

      {audioId && item.channels.includes('instagram') && (
        <div className="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <p className="text-sm font-medium">Check with Instagram</p>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">Sends this Reel and its music to Instagram as a practice. Nothing is posted.{isAdmin ? '' : ' Only an admin can run it.'}</p>
          <button type="button" disabled={!isAdmin || check.state === 'running'} onClick={() => void runCheck()} className={`${secondary} self-start`}>{check.state === 'running' ? 'Checking…' : 'Check the music'}</button>
          {check.state === 'done' && check.result && (
            <p role="status" className={`text-sm ${check.result.accepted ? 'text-green-800 dark:text-green-300' : check.result.accepted === false ? 'text-red-800 dark:text-red-300' : ''}`}>{checkText(check.result)}</p>
          )}
          {check.state === 'error' && <Alert>{check.message}</Alert>}
        </div>
      )}
    </section>
  );
}
