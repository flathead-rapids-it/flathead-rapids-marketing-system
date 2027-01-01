'use client';

import { KIND_LABEL, type Kind } from '../../lib/mail-api';
import { muted } from '../people/parts';

// One plain sentence for each choice. "News and updates" is the marketing kind, "Service" is the guaranteed kind.
const HELP: Record<Kind, string> = {
  marketing: 'Newsletters, events, sign-up calls. Has an unsubscribe link. People who opted out do not get it.',
  guaranteed: 'Practice changes, schedule changes. No unsubscribe link. An admin must approve the layout before it is used.',
};

/** The required choice on a template: News and updates or Service. `value` null means nothing chosen yet. */
export function KindPicker({ value, onChange, disabled }: { value: Kind | null; onChange: (k: Kind) => void; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-2" disabled={disabled}>
      <legend className="font-medium">What kind of email is this? <span className={muted}>(required)</span></legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['marketing', 'guaranteed'] as const).map((k) => (
          <label key={k} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3 ${value === k ? 'border-brand bg-neutral-50 dark:bg-neutral-800' : 'border-neutral-300 dark:border-neutral-700'}`}>
            <input type="radio" name="template-kind" className="mt-1 size-5" required checked={value === k} onChange={() => onChange(k)} />
            <span className="grid gap-1"><span className="font-medium">{KIND_LABEL[k]}</span><span className={`text-sm ${muted}`}>{HELP[k]}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
