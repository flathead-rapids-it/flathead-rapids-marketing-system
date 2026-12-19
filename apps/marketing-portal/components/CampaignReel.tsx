'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import { msg } from './ui';
import type { ReelRender } from '../lib/api';
import { RENDER_POLL_MS, isRenderId, reelCardState } from '../lib/campaigns';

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
