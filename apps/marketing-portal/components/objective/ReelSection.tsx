'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import { useApi } from '../Shell';
import { SyncedPlayer } from '../ReelDetail';
import { Alert, msg } from '../ui';
import type { AudioTrack, ReelRender, ReelViewUrl } from '../../lib/api';
import { formatDuration, reelCardState } from '../../lib/campaigns';
import type { Item } from '../../lib/objectives';
import { IPHONE_NOTE, isIPhone, musicLoading, playerNote, playerNotice } from '../../lib/reelMusic';
import ReelMusic from './ReelMusic';

/**
 * The Reel of a post, top to bottom: state, ONE player (the video with the saved track mixed in), one note, then the Music panel.
 * The track link from Meta lasts about 1.5 days and is never saved, so it is read fresh. A missing or dead link is read once more.
 */
export default function ReelSection({ objectiveId, item, editable, isAdmin, onSaved, render, renderError }: { objectiveId: string; item: Item; editable: boolean; isAdmin: boolean; onSaved: () => void; /** The live render, read by ReelAttach (which also shows the state chip). */ render: ReelRender | null; renderError: string | null }) {
  const api = useApi();
  const reel = item.reel;
  const renderId = reel?.render_id ?? '';
  const audioId = reel?.audio_id ?? null;
  const error = renderError;
  const state = render ? reelCardState(render.status) : null;
  const [view, setView] = useState<ReelViewUrl | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [track, setTrack] = useState<AudioTrack | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const [iphone, setIphone] = useState(false);
  const rereads = useRef(0);
  const live = useRef(true);

  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => setIphone(isIPhone(navigator.userAgent, navigator.maxTouchPoints)), []);

  useEffect(() => {
    if (state !== 'ready') return;
    let on = true;
    setViewError(null);
    api.reelViewUrl(renderId).then((v) => on && setView(v)).catch((e) => on && setViewError(msg(e, 'Could not load the video.')));
    api.audioOffset().then((r) => on && setOffsetMs(r.offset_ms)).catch(() => undefined);
    return () => { on = false; };
  }, [api, renderId, state]);

  // Read the track. A missing link, or a failed read, is tried once more before the page gives up and plays the video alone.
  const read = useCallback(async () => {
    if (!audioId) return;
    try {
      const t = await api.audioTrack(audioId);
      if (!live.current) return;
      setTrack(t);
      if (!t.preview_url) {
        if (rereads.current < 1) { rereads.current += 1; void read(); } else setGaveUp(true);
      }
    } catch {
      if (!live.current) return;
      if (rereads.current < 1) { rereads.current += 1; void read(); } else setGaveUp(true);
    }
  }, [api, audioId]);
  useEffect(() => {
    setTrack(null);
    setGaveUp(false);
    rereads.current = 0;
    void read();
  }, [read]);

  // The song would not load or play (the link may have expired): read it once more, then give up.
  const audioFailed = useCallback(() => {
    if (rereads.current < 1) { rereads.current += 1; void read(); } else setGaveUp(true);
  }, [read]);

  if (!reel) return null;
  const notice = playerNotice(audioId, gaveUp);
  const lengthSec = render?.duration_ms ? render.duration_ms / 1000 : null;

  return (
    <div className="grid max-w-sm gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {render?.duration_ms ? <span className="text-xs text-neutral-500">{formatDuration(render.duration_ms)}</span> : null}
      </div>
      {!render && !error && <Wait active message="Loading the Reel" scroll={false} />}
      {state === 'processing' && <p aria-live="polite" className="text-sm">The video is being made. This page checks again by itself.</p>}
      {state === 'failed' && <Alert>{render?.error || 'The Reel could not be made.'}</Alert>}
      {state === 'ready' && !view && !viewError && <p aria-live="polite" className="text-sm">Loading the video…</p>}
      {state === 'ready' && view && (
        <SyncedPlayer view={view} track={track && !gaveUp ? track : null} offsetMs={offsetMs} lengthSec={lengthSec} volume={reel.audio_volume ?? 100} quiet ownSound={!audioId} waiting={musicLoading(audioId, track?.preview_url, gaveUp)} onAudioFail={audioFailed} />
      )}
      {(error || viewError) && <Alert>{error || viewError}</Alert>}
      {audioId && <p className="text-sm">{playerNote(item.channels)}</p>}
      {notice && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">{notice}</p>}
      {audioId && iphone && <p className="text-xs text-neutral-600 dark:text-neutral-400">{IPHONE_NOTE}</p>}
      <ReelMusic objectiveId={objectiveId} item={item} editable={editable} isAdmin={isAdmin} render={render} track={track} onSaved={onSaved} />
    </div>
  );
}
