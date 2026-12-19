import { ApiError, type Campaign } from '../lib/api';
import { STATUS_LABEL } from '../lib/campaigns';

export const input = 'min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';
/**
 * Button styles. This file is the only source: import `primary`, `secondary`, `danger` (class strings) or use <BusyButton>.
 * Do not copy these into a component. Every button is at least 44 px tall, has a visible focus ring, and looks the same disabled.
 *
 * Slow action? Use <BusyButton busy={working} busyLabel="Making…" onClick={...}>Make the Reel</BusyButton>.
 * It shows a spinner, is disabled, sets aria-busy, and keeps its width (label and busyLabel share one box).
 * Pass variant="secondary" | "danger" (default "primary"). Without busyLabel the label stays and the spinner covers it.
 */
const base = 'min-h-11 rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand';
export const primary = `${base} bg-brand font-semibold text-white`;
export const secondary = `${base} border border-neutral-300 font-medium dark:border-neutral-700`;
export const danger = `${base} bg-red-700 font-semibold text-white`;
/** Text button (Cancel, Remove, Keep it): 44 px tall, underlined, same weight everywhere. */
export const link = 'min-h-11 px-3 font-medium underline';

const VARIANT = { primary, secondary, danger } as const;

export type BusyButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  busy?: boolean;
  /** Text shown with the spinner while busy. Omit to keep the label and cover it with the spinner. */
  busyLabel?: string;
  variant?: keyof typeof VARIANT;
  children?: React.ReactNode;
  /** React 19 passes ref as a prop. */
  ref?: React.Ref<HTMLButtonElement>;
};

function Spinner() {
  return <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent opacity-80 motion-safe:animate-spin" />;
}

export function BusyButton({ busy = false, busyLabel, variant = 'primary', type = 'button', disabled, className = '', children, ...rest }: BusyButtonProps) {
  return (
    <button {...rest} type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={`${VARIANT[variant]} relative inline-grid items-center justify-items-center ${className}`}>
      <span className={`col-start-1 row-start-1 ${busy ? (busyLabel ? 'invisible' : 'opacity-0') : ''}`}>{children}</span>
      {busyLabel && (
        <span className={`col-start-1 row-start-1 flex items-center gap-2 ${busy ? '' : 'invisible'}`}>
          <Spinner />
          {busyLabel}
        </span>
      )}
      {busy && !busyLabel && (
        <span className="col-start-1 row-start-1">
          <Spinner />
        </span>
      )}
    </button>
  );
}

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
