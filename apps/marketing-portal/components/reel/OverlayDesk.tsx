'use client';

import { useRef } from 'react';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { MAX_OVERLAYS } from '../../lib/reel-overlays';
import type { OverlayArt } from '../../lib/preview/overlays';
import { secondary as btn } from '../ui';
import { useReveal } from '../useReveal';
import OverlayLane from './OverlayLane';
import OverlayPanel from './OverlayPanel';
import StampTray from './StampTray';
import type { OverlayEditorState } from './useOverlayEditor';

const totalMsOk = (ed: OverlayEditorState) => ed.totalMs > 0;

/** The note under the lane: what was removed (with Undo), what went wrong, and an address that points at an overlay that is gone. */
export function OverlayNotes({ ed }: { ed: OverlayEditorState }) {
  return (
    <div className="grid gap-1" aria-live="polite">
      {ed.removed && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-neutral-100 p-2 text-sm dark:bg-neutral-900">
          <span className="min-w-0 flex-1">Removed {ed.removed.name}.</span>
          <button type="button" className={btn} aria-label={`Undo removing ${ed.removed.name}`} onClick={ed.undoRemove}>Undo</button>
        </div>
      )}
      {ed.late > 0 && totalMsOk(ed) && <p role="status" className="rounded-md bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{ed.late} overlay{ed.late === 1 ? ' starts' : 's start'} after the end of the Reel, so {ed.late === 1 ? 'it is' : 'they are'} left out when you make it. Move {ed.late === 1 ? 'it' : 'them'} earlier, or make the Reel longer.</p>}
      {ed.notice && <p role="alert" className="rounded-md bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{ed.notice}</p>}
      {ed.missing && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <span className="min-w-0 flex-1">Overlay not found. It may have been removed, or the link is from another Reel.</span>
          <button type="button" className={btn} onClick={ed.clearMissing}>Clear</button>
        </div>
      )}
    </div>
  );
}

/**
 * The overlay controls, in two parts so a wide screen can keep the picture and the panel side by side:
 * 'editor' = the Add button, the tray and the panel of the picked overlay (goes beside the preview);
 * 'lane' = the lane and its notes (goes under the timeline). 'all' = both, stacked.
 * On a phone the page puts the tray in a bottom sheet and the panel in place of its toolbar, and uses only the lane from here.
 */
export default function OverlayDesk({ ed, art, part = 'all', phone = false }: { ed: OverlayEditorState; art: OverlayArt; part?: 'all' | 'lane' | 'editor'; phone?: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  // A pick (from the lane or the picture) brings its panel into view; the first render does not scroll.
  useReveal(panelRef, ed.selectedId, { focus: false });
  const editor = part !== 'lane' && !phone;
  const lane = part !== 'editor';
  return (
    <section aria-label={part === 'lane' ? 'Overlay lane' : 'Stamps and overlays'} data-testid={part === 'lane' ? 'overlay-lane-section' : 'overlay-desk'} className={`${REVEAL_MARGIN} grid min-w-0 gap-2`}>
      {editor && (
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">Stamps, text and logo</h2>
          <button type="button" className={btn} aria-expanded={ed.trayOpen} onClick={() => (ed.trayOpen ? ed.closeTray() : ed.openTray())}>{ed.trayOpen ? 'Close the tray' : 'Add a stamp, text, logo or frame'}</button>
        </div>
      )}
      {editor && ed.trayOpen && (
        <div className="rounded-xl border border-neutral-300 p-3 dark:border-neutral-700">
          <StampTray onPick={ed.add} full={ed.full} count={ed.list.length} max={MAX_OVERLAYS} />
        </div>
      )}
      {lane && <OverlayLane overlays={ed.list} totalMs={ed.totalMs} headMs={ed.headMs} selectedId={ed.selectedId} onSelect={(id) => ed.select(id, { seek: true })} onChange={ed.update} onSeek={ed.seek} />}
      {part !== 'lane' && <OverlayNotes ed={ed} />}
      {editor && ed.selected && (
        <div ref={panelRef}>
          <OverlayPanel key={ed.selected.id} o={ed.selected} art={art} totalMs={ed.totalMs} onChange={ed.update} onDuplicate={() => ed.duplicate(ed.selected!.id)} onDelete={() => ed.remove(ed.selected!.id)} onClose={() => ed.select(null)} />
        </div>
      )}
    </section>
  );
}
