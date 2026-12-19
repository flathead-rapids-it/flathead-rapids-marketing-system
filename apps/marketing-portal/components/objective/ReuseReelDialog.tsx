'use client';

import { BusyButton } from '../ui';

/** Asks once before the same Reel goes into a second post of one objective. Same sheet style as BulkConfirm. */
export default function ReuseReelDialog({ busy = false, onCancel, onConfirm }: { busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-label="Use this Reel again?" className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 md:items-center" onClick={busy ? undefined : onCancel}>
      <div className="grid w-full max-w-md gap-3 rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-2xl dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">Use this Reel again?</h2>
        <p className="text-sm">This Reel is already in another post. Use it again?</p>
        <div className="flex gap-2">
          <BusyButton busy={busy} busyLabel="Adding…" onClick={onConfirm} className="flex-1">Use again</BusyButton>
          <button type="button" disabled={busy} onClick={onCancel} className="min-h-11 px-4 font-medium underline">Cancel</button>
        </div>
      </div>
    </div>
  );
}
