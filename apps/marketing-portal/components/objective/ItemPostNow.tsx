'use client';

import { useRef, useState } from 'react';
import { Alert, BusyButton, danger, secondary } from '../ui';
import RevealAlert from '../RevealAlert';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { DEFAULT_DRY_RUN, REAL_POST_WARNING } from '../../lib/campaigns';
import { objErrorText, type Item } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import ModeChip, { ModeSwitch } from './ModeChip';

const OUTCOME_TEXT: Record<string, string> = {
  posted: 'posted',
  dry_run_done: 'practice run done',
  processing: 'Meta is making the Reel',
  failed: 'failed, nothing was posted',
  unknown: 'not known if it went out. Check the page before trying again',
};

/** Post an approved item now. Practice run is on by default; a real post needs a confirmation. */
export default function ItemPostNow({ item, onDone, disabledReason }: { item: Item; onDone: () => void; /** Set: nothing can be posted now, and this says why. The box stays in place. */ disabledReason?: string }) {
  const api = useObjApi();
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ results: Record<string, string>; dry: boolean } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  useReveal(doneRef, done);

  async function run() {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const r = await api.postNow(item.objective_id, item.id, dryRun);
      setDone({ results: r.results, dry: dryRun });
      onDone();
    } catch (e) {
      setError(objErrorText(e, 'Could not post.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Post now" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Post now</h3>
      {disabledReason ? <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{disabledReason}</p> : (
        <>
      <ModeChip mode={dryRun ? 'practice' : 'live'} band />
      <ModeSwitch dryRun={dryRun} onChange={setDryRun} />
      {item.kind === 'reel' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Facebook posts the video with no music track.</p>}
      <BusyButton variant={dryRun ? 'primary' : 'danger'} busy={busy} busyLabel="Posting…" onClick={() => (dryRun ? void run() : setConfirming(true))}>
        {dryRun ? 'Run practice post' : 'Post for real…'}
      </BusyButton>
        </>
      )}
      {error && <RevealAlert>{error}</RevealAlert>}
      {done && (
        <div ref={doneRef} aria-live="polite" className={`rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900 ${REVEAL_MARGIN}`}>
          <p>{done.dry ? 'Practice run done. Nothing was posted.' : 'Sent. See the result below and in Post history.'}</p>
          <ul className="mt-1 list-disc pl-5">{Object.entries(done.results).map(([c, o]) => <li key={c}>{c}: {OUTCOME_TEXT[o] ?? o}</li>)}</ul>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="pn-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && setConfirming(false)}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="pn-title" className="text-lg font-semibold">Post for real?</h4>
            <p><strong>{REAL_POST_WARNING}</strong> It cannot be taken back from here.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={() => setConfirming(false)} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void run()} className={danger}>Post publicly</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
