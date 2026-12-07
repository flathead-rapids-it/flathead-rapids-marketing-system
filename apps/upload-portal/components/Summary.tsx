'use client';

import type { Item } from '../lib/engine';
import { failureReason } from '../lib/summary';
import type { Stats } from './useUploads';

type Props = {
  items: Item[];
  stats: Stats;
  onRetryAll: () => void;
  onRetry: (id: string) => void;
  onReset: () => void;
};

const BTN = 'min-h-12 rounded-xl px-5 text-base font-semibold';

export default function Summary({ items, stats, onRetryAll, onRetry, onReset }: Props) {
  const failed = items.filter((i) => i.status === 'error');
  const skipped = items.filter((i) => i.status === 'skipped');
  const sent = items.filter((i) => i.status === 'done');
  return (
    <section aria-labelledby="summary-title" className="flex flex-col gap-4 rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
      <h2 id="summary-title" className="text-lg font-semibold">
        {failed.length === 0 ? '✓ Done. Thank you!' : 'Done, but some files did not go through'}
      </h2>
      <ul className="text-base">
        <li>✓ Sent: {stats.done}</li>
        <li>Failed: {failed.length}</li>
        <li>Skipped: {skipped.length}</li>
      </ul>

      {sent.length > 0 && (
        <details className="text-sm">
          <summary className="min-h-12 cursor-pointer py-3 font-medium">Files we received ({sent.length})</summary>
          <ul className="flex flex-col gap-1 pb-2">
            {sent.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">✓ {i.name}</li>
            ))}
          </ul>
        </details>
      )}

      {failed.length > 0 && (
        <div>
          <h3 className="font-medium">Failed</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {failed.map((i) => (
              <li key={i.id}>
                <span className="font-medium [overflow-wrap:anywhere]">{i.name}</span>: {failureReason(i.error)}
              </li>
            ))}
          </ul>
          <button type="button" onClick={onRetryAll} className={`${BTN} mt-3 w-full bg-brand text-white`}>
            Retry all failed
          </button>
        </div>
      )}

      {skipped.length > 0 && (
        <div>
          <h3 className="font-medium">Skipped</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {skipped.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-medium break-all">{i.name}</span>: {i.error}
                </span>
                {i.duplicate && (
                  <button type="button" onClick={() => onRetry(i.id)} className="min-h-12 shrink-0 rounded-lg border border-brand px-3 text-brand">
                    Send anyway
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <button type="button" onClick={onReset} className={`${BTN} border-2 border-brand text-brand`}>
        Send more
      </button>
    </section>
  );
}
