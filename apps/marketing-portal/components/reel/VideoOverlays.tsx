'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OverlayArt } from '../../lib/preview/overlays';
import type { Overlay } from '../../lib/reel-overlays';
import OverlayDesk from './OverlayDesk';
import { useOverlayArt } from './useOverlayArt';
import { useOverlayEditor, type OverlayEditorState } from './useOverlayEditor';

type Ctx = {
  ed: OverlayEditorState;
  art: OverlayArt;
  /** The player that shows the video now says how to move it (Reel ms) and where it is. */
  registerSeek: (fn: ((ms: number) => void) | null) => void;
  reportHead: (ms: number) => void;
};
const VideoCtx = createContext<Ctx | null>(null);

/** The overlay editor of a video Reel, when one is above in the tree (null for photo Reels, which keep theirs in the Timing step). */
export const useVideoOverlays = () => useContext(VideoCtx);

/**
 * Wraps the video Timing step. It owns the overlay list while the step is open. Both video previews (the plain trim player and the speed-plan stage)
 * read it from here to draw the overlays and show the touch handles, so there is one list whichever preview is on screen.
 * `totalMs` is the Reel length: the plan's length, or the trim.
 */
export function VideoOverlays({ initial, totalMs, onCommit, children }: { initial: Overlay[]; totalMs: number; onCommit: (list: Overlay[]) => void; children: ReactNode }) {
  const seekFn = useRef<((ms: number) => void) | null>(null);
  const [head, setHead] = useState(0);
  const last = useRef(0);
  const registerSeek = useCallback((fn: ((ms: number) => void) | null) => { seekFn.current = fn; }, []);
  const reportHead = useCallback((ms: number) => {
    // The previews report every frame while playing. The editor needs it only for "add at the playhead" and the lane's line, so 5 times a second is plenty.
    if (Math.abs(ms - last.current) < 200 && ms !== 0) return;
    last.current = ms;
    setHead(ms);
  }, []);
  const ed = useOverlayEditor({ initial, totalMs, headMs: head, onCommit, seek: (ms) => { seekFn.current?.(ms); reportHead(ms); } });
  const { art } = useOverlayArt(ed.list);
  const value = useMemo(() => ({ ed, art, registerSeek, reportHead }), [ed, art, registerSeek, reportHead]);
  return (
    <VideoCtx.Provider value={value}>
      {children}
      {totalMs > 0 && <OverlayDesk ed={ed} art={art} part="lane" />}
    </VideoCtx.Provider>
  );
}
