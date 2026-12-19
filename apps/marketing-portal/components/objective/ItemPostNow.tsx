'use client';

import { useRef, useState } from 'react';
import { BusyButton, danger, secondary } from '../ui';
import RevealAlert from '../RevealAlert';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { DEFAULT_DRY_RUN, REAL_POST_WARNING } from '../../lib/campaigns';
import { objErrorText, type Item } from '../../lib/objectives';
import { postNowLine, type ScheduleRow } from '../../lib/schedule';
import { useObjApi } from './useObjApi';
import ModeChip from './ModeChip';
import { RealPostSwitch, toRows } from './ItemSchedule';
import { PUBLISH_COPY as T } from '../../lib/glossary';

/** Post an approved item now. Practice run is on by default; a real post needs the LIVE switch and then a second confirmation. */
export default function ItemPostNow({ item, rows, onRows, onDone, disabledReason }: { item: Item; /** The post's schedule rows. ItemView owns them; the rows are shown once, in Schedule. */ rows: ScheduleRow[]; onRows: (rows: ScheduleRow[]) => void; onDone: () => void; /** Set: nothing can be posted now, and this says why. The box stays in place. */ disabledReason?: string }) {
  const api = useObjApi();
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ dry: boolean; at: number } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const postBox = useRef<HTMLDivElement>(null);
  /** Cancel or Escape: focus goes back to the button that opened the dialog. */
  const cancelConfirm = () => { setConfirming(false); postBox.current?.querySelector('button')?.focus(); };
  useReveal(doneRef, done);

  async function run() {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const r = await api.postNow(item.objective_id, item.id, dryRun);
      onRows(toRows(r.data));
      setDone({ dry: dryRun, at: Date.now() });
      onDone();
    } catch (e) {
      setError(objErrorText(e, T.postFail));
    } finally {
      setBusy(false);
    }
  }

  const locked = !!disabledReason;
  const reasonId = `pn-why-${item.id}`;

  return (
    <section aria-label="Post now" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Post now</h3>
      {!locked && (dryRun ? <p className="text-sm text-neutral-600 dark:text-neutral-400">{T.practiceOne}</p> : <ModeChip mode="live" band />)}
      {item.kind === 'reel' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Facebook posts the video with no music track.</p>}
      {!locked && (
        <div ref={postBox}>
          <BusyButton variant={dryRun ? 'secondary' : 'danger'} busy={busy} busyLabel="Posting…" onClick={() => (dryRun ? void run() : setConfirming(true))}>
            {dryRun ? T.postNowPractice : T.postNowReal}
          </BusyButton>
        </div>
      )}
      {!locked && <RealPostSwitch dryRun={dryRun} onChange={setDryRun} />}
      {locked && <p id={reasonId} role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{disabledReason}</p>}
      {error && <RevealAlert>{error}</RevealAlert>}
      {done && (
        <div ref={doneRef} aria-live="polite" className={`grid gap-2 rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900 ${REVEAL_MARGIN}`}>
          <p>{postNowLine(done.dry, rows)}</p>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="pn-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && cancelConfirm()}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="pn-title" className="text-lg font-semibold">Post for real now?</h4>
            <p><strong>{REAL_POST_WARNING}</strong> It cannot be taken back from here.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={cancelConfirm} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void run()} className={danger}>Post publicly</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
