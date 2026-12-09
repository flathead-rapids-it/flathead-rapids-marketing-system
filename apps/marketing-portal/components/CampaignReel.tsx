'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import { Alert, input, msg, secondary } from './ui';
import type { Channel, CampaignReel, ReelRender } from '../lib/api';
import {
  REEL_CARD_LABEL, RENDER_POLL_MS, attachProblem, buildReelInput, formatDuration, isRenderId, reelCardState, reelNotes, type ReelCardState,
} from '../lib/campaigns';

const tone: Record<ReelCardState, string> = {
  processing: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  ready: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100',
  failed: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
};

/** Reads one render. While it is processing it asks again every few seconds, and stops on ready or failed. */
export function useRender(renderId: string | null) {
  const api = useApi();
  const [render, setRender] = useState<ReelRender | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRender(null);
    setError(null);
    if (!renderId || !isRenderId(renderId)) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const r = (await api.reelRenderStatus(renderId)).data;
        if (!live) return;
        setRender(r);
        setError(null);
        if (reelCardState(r.status) === 'processing') timer = setTimeout(tick, RENDER_POLL_MS);
      } catch (e) {
        if (!live) return;
        setError(msg(e, 'Could not check the Reel.'));
        timer = setTimeout(tick, RENDER_POLL_MS * 3);
      }
    };
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, renderId]);

  return { render, error };
}

/** The Reel of a campaign: player, state, length, music and where the music is used. */
export function ReelCard({ renderId, targets, reel }: { renderId: string; targets: Channel[] | null; reel: Pick<CampaignReel, 'audio_id' | 'audio_title' | 'audio_artist'> | null }) {
  const api = useApi();
  const { render, error } = useRender(renderId);
  const state = render ? reelCardState(render.status) : null;
  const [play, setPlay] = useState<{ url: string; poster_url?: string | null } | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);

  useEffect(() => {
    if (state !== 'ready') return;
    let live = true;
    api.reelPlayUrl(renderId).then((p) => live && setPlay(p)).catch((e) => live && setPlayError(msg(e, 'Could not load the video.')));
    return () => {
      live = false;
    };
  }, [api, renderId, state]);

  return (
    <section aria-label="Reel" className="grid max-w-sm gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Reel</h3>
        {state && <span role="status" className={`rounded px-2 py-0.5 text-xs font-medium ${tone[state]}`}>{REEL_CARD_LABEL[state]}</span>}
        {render?.duration_ms ? <span className="text-xs text-neutral-500">{formatDuration(render.duration_ms)}</span> : null}
      </div>
      {!render && !error && <p aria-live="polite" className="text-sm">Loading…</p>}
      {state === 'processing' && <p aria-live="polite" className="text-sm">The video is being made. This page checks again by itself.</p>}
      {state === 'failed' && <Alert>{render?.error || 'The Reel could not be made.'}</Alert>}
      {state === 'ready' && play && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- club photos and video, no speech track to caption
        <video controls preload="none" poster={play.poster_url ?? undefined} src={play.url} className="aspect-[9/16] w-full rounded-md bg-black" />
      )}
      {(error || playError) && <Alert>{error || playError}</Alert>}
      <ul className="grid gap-1 text-sm text-neutral-700 dark:text-neutral-300">
        {reelNotes(targets, reel).map((n) => <li key={n}>{n}</li>)}
      </ul>
    </section>
  );
}

/** Pick a finished Reel for a draft campaign. The id comes from the Reel builder. */
export function AttachReel({ campaignId, keep, onAttached, postId }: { campaignId: string; keep: CampaignReel | null; onAttached: (r: CampaignReel) => void; /** An extra Reel post of the campaign. Absent: the campaign's own Reel. */ postId?: string }) {
  const api = useApi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = text.trim();
  const { render, error: checkError } = useRender(isRenderId(id) ? id : null);
  const problem = attachProblem(render);

  const save = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      onAttached(await (postId ? api.setPostReel(campaignId, postId, buildReelInput(id, keep)) : api.setCampaignReel(campaignId, buildReelInput(id, keep))));
      setText('');
    } catch (e) {
      setError(msg(e, 'Could not attach the Reel.'));
    } finally {
      setBusy(false);
    }
  }, [api, campaignId, id, keep, onAttached, postId]);

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="grid max-w-sm gap-2 text-sm" aria-label="Attach a Reel">
      <label className="grid gap-1">
        {keep ? 'Use a different Reel (Reel id)' : 'Reel id (from the Reel builder)'}
        <input value={text} onChange={(e) => setText(e.target.value)} className={input} spellCheck={false} autoComplete="off" />
      </label>
      {id && !isRenderId(id) && <p className="text-neutral-600 dark:text-neutral-400">That does not look like a Reel id.</p>}
      {render && <p aria-live="polite">{problem ?? 'This Reel is ready.'}</p>}
      {checkError && <Alert>{checkError}</Alert>}
      {error && <Alert>{error}</Alert>}
      <button type="submit" disabled={busy || !render || !!problem} className={secondary}>{busy ? 'Saving…' : keep ? 'Use this Reel' : 'Attach Reel'}</button>
    </form>
  );
}
