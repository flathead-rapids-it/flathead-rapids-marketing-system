'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import { Alert, BusyButton, input, msg } from './ui';
import type { Channel, CampaignReel, ReelRender } from '../lib/api';
import {
  RENDER_POLL_MS, attachProblem, buildReelInput, isRenderId, reelCardState,
} from '../lib/campaigns';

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
      <BusyButton type="submit" variant="secondary" busy={busy} busyLabel="Saving…" disabled={!render || !!problem}>{keep ? 'Use this Reel' : 'Attach Reel'}</BusyButton>
    </form>
  );
}
