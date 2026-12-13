'use client';

import { memo } from 'react';
import type { Item } from '../lib/engine';
import { MAX_RETRIES } from '../lib/retry';
import { describeFile, mayBeReducedCopy } from '../lib/files';
import { tileLabel } from '../lib/preview';

const BTN = 'min-h-12 min-w-12 rounded-lg px-3 text-sm';

type Props = {
  item: Item;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
};

/** Memoized: only a row whose own item object changed re-renders. */
function FileRow({ item: it, onRetry, onDismiss }: Props) {
  const active = it.status === 'uploading' || it.status === 'finishing';
  const pct = Math.round(it.progress * 100);
  return (
    // content-visibility: rows scrolled off screen are not laid out or painted, so a long list stays light.
    <li className="flex items-center gap-3 rounded-xl border border-neutral-200 p-3 [contain-intrinsic-size:auto_88px] [content-visibility:auto] dark:border-neutral-800">
      {it.previewUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={it.previewUrl} alt="" width={64} height={64} className="size-16 shrink-0 rounded-lg object-cover" />
      ) : (
        <div aria-hidden className="flex size-16 shrink-0 flex-col items-center justify-center rounded-lg bg-neutral-100 text-xs font-semibold text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
          <span className="text-xl">{it.mimeType.startsWith('video/') ? '▶' : '🖼'}</span>
          {tileLabel(it.name, it.mimeType)}
        </div>
      )}

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{it.name}</p>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">{describeFile(it.mimeType, it.size)}</p>

        {active && <p className="mt-1 text-sm font-medium">{it.status === 'finishing' ? 'Finishing…' : `Uploading ${pct}%`}</p>}
        {active && (
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label={`Uploading ${it.name}`}
            className="mt-2 h-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
          >
            <div className="h-full bg-brand transition-[width] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
          </div>
        )}
        {active && it.retries > 0 && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            Connection trouble. Trying again ({it.retries} of {MAX_RETRIES})…
          </p>
        )}
        {it.status === 'queued' && <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">Waiting…</p>}
        {it.status === 'done' && !it.alreadyHave && !it.rejectedBefore && <p className="mt-1 text-sm font-medium text-green-700 dark:text-green-400">✓ Received</p>}
        {it.status === 'done' && it.rejectedBefore && <p className="mt-1 text-sm font-medium text-amber-700 dark:text-amber-400">We can't use this photo. It was turned down before.</p>}
        {it.status === 'done' && it.alreadyHave && <p className="mt-1 text-sm font-medium text-green-700 dark:text-green-400">✓ Thank you! We already have this photo.</p>}
        {it.status === 'done' && !it.alreadyHave && !it.rejectedBefore && mayBeReducedCopy(it.name, it.mimeType, it.size) && (
          <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
            Hint: this may be a reduced copy. If you have the original, send that one too.
          </p>
        )}
        {(it.status === 'error' || it.status === 'skipped') && <p className="mt-1 text-sm text-red-700 dark:text-red-400">{it.status === 'error' ? 'Failed. ' : ''}{it.error}</p>}
      </div>

      {(it.status === 'error' || it.status === 'skipped') && (
        <div className="flex shrink-0 flex-col gap-1">
          {it.status === 'error' && (
            <button type="button" onClick={() => onRetry(it.id)} className={`${BTN} border border-brand font-medium text-brand`}>
              Retry
            </button>
          )}
          {it.duplicate && (
            <button type="button" onClick={() => onRetry(it.id)} className={`${BTN} border border-brand font-medium text-brand`}>
              Send anyway
            </button>
          )}
          <button type="button" onClick={() => onDismiss(it.id)} className={`${BTN} text-neutral-500 dark:text-neutral-400`}>
            Dismiss
          </button>
        </div>
      )}
    </li>
  );
}

export default memo(FileRow);
