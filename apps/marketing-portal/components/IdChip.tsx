'use client';

import { shortId, SHORT_ID_LENGTH } from '../lib/deeplink';
import { useCopied } from './useCopied';

/**
 * Visible short ID with a copy button. Tap copies the FULL id.
 * <IdChip id={asset.id} label="Asset ID" />
 * - id: full ID (shown shortened to the last `length` characters, upper-case).
 * - label: what the ID is, used in the accessible name ("Copy Asset ID") and as a visible prefix when `showLabel`.
 * - Announces "Copied" via aria-live. 44 px tall tap target.
 */
export default function IdChip({
  id,
  label = 'ID',
  length = SHORT_ID_LENGTH,
  showLabel = false,
  className = '',
}: {
  id: string;
  label?: string;
  length?: number;
  showLabel?: boolean;
  className?: string;
}) {
  const [state, copy] = useCopied();
  return (
    <span className={`inline-flex items-center ${className}`}>
      <button
        type="button"
        onClick={() => copy(id)}
        title={id}
        aria-label={`Copy ${label} ${id}`}
        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-neutral-300 px-3 text-sm dark:border-neutral-700"
      >
        {showLabel && <span className="text-neutral-600 dark:text-neutral-400">{label}</span>}
        <code className="font-mono">{shortId(id, length)}</code>
        <span aria-hidden="true" className="text-xs text-neutral-600 dark:text-neutral-400">
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}
        </span>
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === 'copied' ? `${label} copied` : state === 'failed' ? `Could not copy ${label}` : ''}
      </span>
    </span>
  );
}
