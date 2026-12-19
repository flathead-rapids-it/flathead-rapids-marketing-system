'use client';

import IdChip from './IdChip';

/**
 * Shown when a deep-link param is set but the item is missing or not visible to this role.
 * <NotFound what="asset" id={param} kind="not_found" backHref="/library/" backLabel="Back to Library" />
 * kind 'forbidden' says "You do not have access"; 'not_found' (default) says "We could not find this <what>".
 * The ID stays visible and copyable so it can be quoted. Never redirects.
 */
export default function NotFound({
  what,
  id,
  kind = 'not_found',
  backHref,
  backLabel,
  onRetry,
}: {
  what: string;
  id: string;
  kind?: 'not_found' | 'forbidden';
  backHref: string;
  backLabel: string;
  /** Optional: shows a Try again button that asks for the item once more. */
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-start gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
      <h2 className="text-lg font-semibold">
        {kind === 'forbidden' ? `You do not have access to this ${what}` : `We could not find this ${what}`}
      </h2>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        {kind === 'forbidden' ? 'Ask an admin if you need it.' : `It may have been deleted, or the link may be wrong. Quote this ID if you ask for help.`}
      </p>
      <IdChip id={id} label={`${what} ID`} length={Math.max(id.length, 1)} showLabel className="max-w-full [&_code]:break-all [&_button]:max-w-full [&_button]:flex-wrap" />
      <div className="flex flex-wrap gap-2">
        <a href={backHref} className="inline-flex min-h-11 items-center rounded-lg bg-brand px-4 font-semibold text-white">
          {backLabel}
        </a>
        {onRetry && <button type="button" onClick={onRetry} className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">Try again</button>}
      </div>
    </div>
  );
}
