'use client';

import { useState } from 'react';
import Media from './Media';
import type { Asset } from '../lib/api';
import { gridUrl } from '../lib/library';
import { hideAllowed } from '../lib/selection';

/**
 * Confirm sheet for hiding many photos. It says how many, shows the first six, and turns the button on
 * only after the number is typed. Not window.confirm: that cannot show pictures and is easy to tap through.
 */
export default function BulkConfirm({ count, preview, busy, onCancel, onConfirm }: { count: number; preview: Asset[]; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState('');
  return (
    <div role="dialog" aria-modal="true" aria-label="Confirm delete" className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 md:items-center" onClick={busy ? undefined : onCancel}>
      <div className="grid w-full max-w-md gap-3 rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-2xl dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">
          Delete {count} photo{count === 1 ? '' : 's'}?
        </h2>
        <p className="text-sm">They disappear from the Library and the photo picker. An admin can bring each one back. Photos in a campaign that is waiting, approved or scheduled are skipped.</p>
        <ul aria-label="First photos" className="grid grid-cols-3 gap-2">
          {preview.slice(0, 6).map((a) => (
            <li key={a.id} className="min-w-0">
              <Media url={gridUrl(a)} mime={a.mime_type} alt={a.title ?? a.original_name} thumb className="aspect-square w-full rounded" />
            </li>
          ))}
        </ul>
        {count > 6 && <p className="text-sm text-neutral-600 dark:text-neutral-400">and {count - 6} more</p>}
        <label className="grid gap-1 text-sm">
          Type {count} to turn the button on.
          <input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="numeric" autoComplete="off" className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
        </label>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !hideAllowed(typed, count)} onClick={onConfirm} className="min-h-11 flex-1 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-40">
            {busy ? 'Deleting…' : `Delete ${count}`}
          </button>
          <button type="button" disabled={busy} onClick={onCancel} className="min-h-11 px-4 font-medium underline">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
