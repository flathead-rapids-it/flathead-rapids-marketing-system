'use client';

import { useRef, useState } from 'react';
import RevealAlert from '../RevealAlert';
import { BusyButton } from '../ui';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { objErrorText, type Item } from '../../lib/objectives';
import { postNowLine, type ScheduleRow } from '../../lib/schedule';
import { useObjApi } from './useObjApi';
import ConfirmPost from './ConfirmPost';
import { toRows } from './ItemSchedule';
import { PUBLISH_COPY as T } from '../../lib/glossary';

/** Post an approved item now. Always a real post: one confirm dialog (what, where, when) with Cancel and Post. */
export default function ItemPostNow({ item, rows, onRows, onDone, disabledReason }: { item: Item; /** The post's schedule rows. ItemView owns them; the rows are shown once, in Schedule. */ rows: ScheduleRow[]; onRows: (rows: ScheduleRow[]) => void; onDone: () => void; /** Set: nothing can be posted now, and this says why. The box stays in place. */ disabledReason?: string }) {
  const api = useObjApi();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const postBox = useRef<HTMLDivElement>(null);
  useReveal(doneRef, done);
  const opener = () => postBox.current?.querySelector('button') as HTMLButtonElement | null;
  /** Cancel or Escape: focus goes back to the button that opened the dialog. */
  const cancelConfirm = () => { setConfirming(false); opener()?.focus(); };

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // The real-post value is sent explicitly: dry_run false.
      const r = await api.postNow(item.objective_id, item.id, false);
      onRows(toRows(r.data));
      setDone(Date.now());
      onDone();
    } catch (e) {
      setError(objErrorText(e, T.postFail));
    } finally {
      setBusy(false);
      setConfirming(false);
      opener()?.focus();
    }
  }

  const locked = !!disabledReason;
  const reasonId = `pn-why-${item.id}`;

  return (
    <section aria-label="Post now" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Post now</h3>
      {item.kind === 'reel' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Facebook posts the video with no music track.</p>}
      {!locked && (
        <div ref={postBox}>
          <BusyButton variant="secondary" busy={busy && !confirming} busyLabel="Posting…" onClick={() => setConfirming(true)}>{T.postNow}</BusyButton>
        </div>
      )}
      {locked && <p id={reasonId} role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{disabledReason}</p>}
      {error && <RevealAlert>{error}</RevealAlert>}
      {done && (
        <div ref={doneRef} aria-live="polite" className={`grid gap-2 rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900 ${REVEAL_MARGIN}`}>
          <p>{postNowLine(rows)}</p>
        </div>
      )}
      {confirming && (
        <ConfirmPost title={T.confirmNowTitle} what={item.caption?.trim().slice(0, 120) || (item.kind === 'reel' ? 'A Reel' : 'A post')} channels={item.channels} when="Right now" busy={busy} onCancel={cancelConfirm} onPost={() => void run()} />
      )}
    </section>
  );
}
