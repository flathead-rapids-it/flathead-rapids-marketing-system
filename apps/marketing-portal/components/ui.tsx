import { ApiError, type Campaign } from '../lib/api';
import { STATUS_LABEL } from '../lib/campaigns';

export const input = 'min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';
export const primary = 'min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-50';
export const secondary = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-50 dark:border-neutral-700';

export const msg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export function Alert({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{children}</p>;
}

export function StatusBadge({ status }: { status: Campaign['status'] }) {
  const tone =
    status === 'approved' || status === 'posted' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
    : status === 'rejected' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
    : status === 'pending_approval' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
    : 'bg-neutral-100 dark:bg-neutral-900';
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${tone}`}>{STATUS_LABEL[status] ?? status}</span>;
}
