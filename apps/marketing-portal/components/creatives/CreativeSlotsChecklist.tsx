'use client';

import { approvalGate, pickVariant, staleText, statusView, type Master, type Variant } from './model';
import { slotInfo } from './slots';
import { StatusChip, muted } from './parts';

export { approvalGate };

/**
 * The list of ad sizes a plan needs, each with its state, and a sentence for whether the plan may be sent for approval.
 * For the ads plan editor (slice C2) to import:
 *   import CreativeSlotsChecklist from '../creatives/CreativeSlotsChecklist';
 *   <CreativeSlotsChecklist required={requiredSlots(plan)} variants={rows} master={master} hrefFor={(slot) => `/creatives/?id=${master.id}&slot=${slot}`} />
 * Pure view: it loads nothing. `required` are slot ids, `variants` the rows of the master (GET /creatives/:id), `master` gives the current versions.
 * Same rule as the package gate: only `valid` rows of the current picture count; valid_unverified never does.
 * To disable Send for approval, call the same rule yourself: `approvalGate(required, variants, master).ok` (exported below).
 */
export default function CreativeSlotsChecklist({
  required, variants, master, hrefFor,
}: {
  required: readonly string[];
  variants: readonly Variant[];
  master: Pick<Master, 'media_version' | 'copy_version'>;
  hrefFor?: (slotId: string) => string;
}) {
  const gate = approvalGate(required, variants, master);
  const ready = required.length - gate.missing.length;
  return (
    <section aria-label="Ad sizes this plan needs" className="grid gap-3">
      <p role="status" aria-live="polite" className="font-medium">
        {required.length === 0 ? 'No ad sizes chosen yet.' : gate.ok ? `All ${required.length} ad sizes are ready.` : `${ready} of ${required.length} ad sizes are ready.`}
      </p>
      <ul className="grid gap-2">
        {required.map((id) => {
          const { variant, stale } = pickVariant(id, variants, master);
          const view = statusView(variant);
          const label = slotInfo(id)?.label ?? id;
          const href = hrefFor?.(id);
          return (
            <li key={id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {href ? <a href={href} className="font-medium underline">{label}</a> : <span className="font-medium">{label}</span>}
                {stale && <span className={`block text-sm ${muted}`}>{staleText(variant?.stale_reason ?? null) ?? stale}</span>}
              </span>
              <StatusChip view={stale ? { label: 'Out of date', icon: '!', tone: 'warn', hint: stale } : view} />
            </li>
          );
        })}
      </ul>
      {!gate.ok && required.length > 0 && <p className={`text-sm ${muted}`}>Send for approval stays off until every size above is Valid.</p>}
    </section>
  );
}
