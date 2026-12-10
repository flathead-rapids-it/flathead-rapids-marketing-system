'use client';

import { useState } from 'react';
import { MODE_LABEL, type PostMode } from '../../lib/campaigns';

const TONE: Record<PostMode, string> = {
  practice: 'bg-neutral-100 text-neutral-900 border-neutral-300 dark:bg-neutral-900 dark:text-neutral-100 dark:border-neutral-700',
  live: 'bg-red-700 text-white border-red-700',
  paused: 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-100',
  mixed: 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-100',
};

/** Practice to live is its own step: a named button and a typed word. Live back to practice needs no confirm. */
export function ModeSwitch({ dryRun, onChange }: { dryRun: boolean; onChange: (dry: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const close = () => { setAsking(false); setTyped(''); };
  return (
    <>
      <button type="button" onClick={() => (dryRun ? setAsking(true) : onChange(true))} className="min-h-11 w-fit rounded-lg border border-neutral-400 px-4 text-sm font-medium">
        {dryRun ? 'Make this post LIVE…' : 'Back to practice'}
      </button>
      {asking && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="live-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && close()}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="live-title" className="text-lg font-semibold">Make this post LIVE?</h4>
            <p>{MODE_LABEL.live}. Type LIVE to switch.</p>
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type LIVE to confirm" className="min-h-11 rounded-lg border border-neutral-400 px-3" />
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={close} className="min-h-11 px-4 font-medium underline">Cancel</button>
              <button type="button" disabled={typed.trim().toUpperCase() !== 'LIVE'} onClick={() => { onChange(false); close(); }} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">Make LIVE</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Shows the mode in words, never by colour alone. `band` is the full-width form for a panel. */
export default function ModeChip({ mode, band = false }: { mode: PostMode; band?: boolean }) {
  return (
    <p data-mode={mode} className={`${band ? 'w-full rounded-md px-3 py-2' : 'w-fit rounded-full px-3 py-1'} border text-sm font-semibold ${TONE[mode]}`}>
      {MODE_LABEL[mode]}
    </p>
  );
}
