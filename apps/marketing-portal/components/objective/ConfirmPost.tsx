'use client';

import { BusyButton, secondary } from '../ui';
import { CHANNEL_LABEL, type Channel } from '../../lib/objectives';

/**
 * The one last question before anything goes to Facebook or Instagram: what, where, when. Buttons: Cancel and Post.
 * No typed word. While the request runs, Post is disabled and shows a spinner, so Enter or a double tap cannot send twice.
 * The caller returns focus to the button that opened it when `onCancel` runs or the request ends.
 */
export default function ConfirmPost({ title, what, channels, when, postLabel = 'Post', busyLabel = 'Posting…', busy, onCancel, onPost }: {
  title: string;
  what: string;
  /** Left out when the dialog covers several posts. */
  channels?: Channel[];
  /** "Now" or a Denver time such as "Thu, Dec 10, 6:00 PM". */
  when: string;
  postLabel?: string;
  busyLabel?: string;
  busy: boolean;
  onCancel: () => void;
  onPost: () => void;
}) {
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-post-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && !busy && onCancel()}>
      <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
        <h4 id="confirm-post-title" className="text-lg font-semibold">{title}</h4>
        <dl className="grid gap-1 text-sm">
          <div><dt className="inline font-semibold">What: </dt><dd className="inline break-words">{what}</dd></div>
          {channels && <div><dt className="inline font-semibold">Where: </dt><dd className="inline">{channels.map((c) => CHANNEL_LABEL[c]).join(' and ')}</dd></div>}
          <div><dt className="inline font-semibold">When: </dt><dd className="inline">{when}</dd></div>
        </dl>
        <p className="text-sm">This is public. It cannot be taken back from here.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={busy} onClick={onCancel} className={secondary}>Cancel</button>
          <BusyButton variant="danger" busy={busy} busyLabel={busyLabel} onClick={onPost}>{postLabel}</BusyButton>
        </div>
      </div>
    </div>
  );
}
