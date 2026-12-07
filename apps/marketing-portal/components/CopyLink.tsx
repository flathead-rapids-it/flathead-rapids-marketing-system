'use client';

import { currentLink } from '../lib/deeplink';
import { useCopied } from './useCopied';

/**
 * Button that copies a link to the current page with `params` as its query
 * (filters or the open item), e.g. <CopyLink params={{ asset: asset.id, type: 'photo' }} />.
 * Uses the phone share sheet when `navigator.share` exists, else the clipboard.
 */
export default function CopyLink({
  params,
  label = 'Copy link',
  className = '',
}: {
  params: Record<string, string | null | undefined>;
  label?: string;
  className?: string;
}) {
  const [state, copy] = useCopied();
  async function onClick() {
    const url = currentLink(params);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ url });
        return;
      } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError') return; // person closed the sheet
      }
    }
    await copy(url);
  }
  return (
    <span className={`inline-flex items-center ${className}`}>
      <button
        type="button"
        onClick={onClick}
        className="inline-flex min-h-11 items-center rounded-md border border-neutral-300 px-3 text-sm font-medium dark:border-neutral-700"
      >
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Copy failed' : label}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Could not copy the link' : ''}
      </span>
    </span>
  );
}
