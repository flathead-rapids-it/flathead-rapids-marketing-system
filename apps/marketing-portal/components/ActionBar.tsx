'use client';

import { BusyButton, secondary } from './ui';
import { useKeyboardInset } from './useKeyboardInset';
import { primaryState } from '../lib/actionBar';

/**
 * One action bar for every step. Sticky at the bottom (above the phone tabs, which include the home-bar inset),
 * Back on the left, one primary action on the right, in the same slot on every step and every visit.
 *
 *   <ActionBar
 *     back={{ onClick: back, disabled: idx === 0 }}                       // omit on the first step: the slot stays empty
 *     primary={{ label: 'Next', onClick: next, busy: !!prep, busyLabel: 'Preparing 3 of 8…',
 *                disabled: timingBad, reason: 'Fix the timing problems above.' }}
 *   >
 *     <Wait ... />                                                         // optional: a status line above the buttons
 *   </ActionBar>
 *
 * - busy: spinner in the button, disabled, same width.
 * - disabled + reason: the reason shows as text above the buttons and is linked with aria-describedby.
 * - Do not render a second primary button elsewhere on the step. Pass `id` if two bars could exist at once.
 */
export type ActionBarProps = {
  back?: { label?: string; onClick: () => void; disabled?: boolean };
  primary?: { label: string; onClick: () => void; busy?: boolean; busyLabel?: string; disabled?: boolean; reason?: string | null; variant?: 'primary' | 'danger' };
  /** Phone: sits between Back and the primary action, in the same row (no extra row of height). */
  middle?: React.ReactNode;
  id?: string;
  children?: React.ReactNode;
};

export default function ActionBar({ back, primary, middle, id = 'action-bar', children }: ActionBarProps) {
  useKeyboardInset();
  const st = primary ? primaryState(primary) : null;
  const reasonId = `${id}-reason`;
  return (
    <div className="sticky bottom-[var(--bar-bottom,var(--tabbar-h))] z-10 -mx-4 mt-auto grid gap-1 border-t border-neutral-200 bg-white px-4 py-1 shadow-[0_-6px_8px_-6px_rgba(0,0,0,0.15)] md:bottom-0 md:gap-2 md:py-2 md:pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950" data-action-bar>
      {children}
      {st?.reason && (
        <p id={reasonId} className="text-xs leading-tight text-neutral-700 md:text-sm dark:text-neutral-300">
          {st.reason}
        </p>
      )}
      <div className="flex items-center justify-between gap-2 max-md:flex-wrap max-md:gap-1 max-md:[&>*]:min-w-0 max-md:[&>button]:px-3 max-md:[&>button]:text-sm">
        {back ? (
          <button type="button" className={secondary} disabled={back.disabled} onClick={back.onClick}>
            {back.label ?? 'Back'}
          </button>
        ) : (
          <span aria-hidden />
        )}
        {middle}
        {primary && st && (
          <BusyButton variant={primary.variant ?? 'primary'} busy={st.busy} busyLabel={primary.busyLabel} disabled={st.disabled} aria-describedby={st.reason ? reasonId : undefined} onClick={primary.onClick}>
            {primary.label}
          </BusyButton>
        )}
      </div>
    </div>
  );
}
