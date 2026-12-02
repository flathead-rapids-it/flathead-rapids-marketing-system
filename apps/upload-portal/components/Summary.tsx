'use client';

import type { Item } from '../lib/engine';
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

      {failed.length > 0 && (
        <div>
          <h3 className="font-medium">Failed</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {failed.map((i) => (
              <li key={i.id}>
                <span className="font-medium break-all">{i.name}</span>: {i.error}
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
