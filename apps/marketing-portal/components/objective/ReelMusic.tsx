'use client';

import { useCallback, useEffect, useState } from 'react';
import MusicPicker from '../MusicPicker';
import { Alert, BusyButton, primary, secondary } from '../ui';
import type { AudioTrack, ReelRender } from '../../lib/api';
import { objErrorText, type Item } from '../../lib/objectives';
import { checkText, clampVolume, reelMusicBody, reelVolumeBody, renderMusicDiffers, savedTrackLabel, type MusicCheck } from '../../lib/reelMusic';
import { trackLabel } from '../../lib/reels';
import { useObjApi } from './useObjApi';

/**
 * The music of a Reel post: the saved track and volumes, a way to change them, and a check that asks Instagram to accept it.
 * The preview is the one player above this panel. Nothing here posts anything.
 */
export default function ReelMusic({ objectiveId, item, editable, isAdmin, render, track, onSaved }: { objectiveId: string; item: Item; editable: boolean; isAdmin: boolean; render: ReelRender | null; track: AudioTrack | null; onSaved: () => void }) {
  const obj = useObjApi();
  const reel = item.reel;
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [music, setMusic] = useState(100);
  const [video, setVideo] = useState(100);
  const [check, setCheck] = useState<{ state: 'idle' | 'running' | 'done' | 'error'; result?: MusicCheck; message?: string }>({ state: 'idle' });
  const audioId = reel?.audio_id ?? null;

  useEffect(() => {
    setMusic(reel?.audio_volume ?? 100);
    setVideo(reel?.video_volume ?? 100);
    setCheck({ state: 'idle' });
  }, [reel?.audio_id, reel?.audio_volume, reel?.video_volume]);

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

  return (
    <section aria-label="Music" className="grid max-w-sm gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h4 className="font-semibold">Music</h4>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">The track Instagram adds to this Reel, and how loud it is.</p>
      {saved ? (
        <p className="text-sm"><span aria-hidden>♪ </span><strong>{saved}</strong>{track?.duration_ms ? ` · ${Math.round(track.duration_ms / 1000)} s` : ''}</p>
      ) : (
        <p className="text-sm">No music is saved.</p>
      )}

      {audioId && (
        <div className="grid gap-2 text-sm">
          <label className="grid gap-1">Music volume: {music}
            <input type="range" min={1} max={100} step={1} value={music} disabled={!editable || busy} onChange={(e) => setMusic(clampVolume(Number(e.target.value)))} className="h-11 w-full" />
          </label>
          <label className="grid gap-1">Video sound volume: {video}
            <input type="range" min={1} max={100} step={1} value={video} disabled={!editable || busy} onChange={(e) => setVideo(clampVolume(Number(e.target.value)))} className="h-11 w-full" />
          </label>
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
          <MusicPicker selectedId={audioId} disabled={busy} onPick={(t) => void save(reelMusicBody(reel, { track: t, audio_volume: music, video_volume: video }))} />
          <button type="button" disabled={busy} onClick={() => setPicking(false)} className={`${secondary} self-start`}>Cancel</button>
        </div>
      )}
      {!editable && <p className="text-xs text-neutral-600 dark:text-neutral-400">Music can be changed while the post is a draft.</p>}
      {error && <Alert>{error}</Alert>}

      {audioId && item.channels.includes('instagram') && (
        <div className="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <BusyButton variant="secondary" busy={check.state === 'running'} busyLabel="Checking…" disabled={!isAdmin} onClick={() => void runCheck()} className="self-start">Check the music</BusyButton>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">A practice run with Instagram. Nothing is posted.{isAdmin ? '' : ' Admins only.'}</p>
          {check.state === 'done' && check.result && (
            <p role="status" className={`text-sm ${check.result.accepted ? 'text-green-800 dark:text-green-300' : check.result.accepted === false ? 'text-red-800 dark:text-red-300' : ''}`}>{checkText(check.result)}</p>
          )}
          {check.state === 'error' && <Alert>{check.message}</Alert>}
        </div>
      )}
    </section>
  );
}
