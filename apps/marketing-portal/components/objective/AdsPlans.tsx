'use client';

import { useEffect, useState } from 'react';
import type { AdPlanRow } from '../../lib/ads-api';
import { plansForObjective } from '../../lib/ads-nav';
import { PLATFORM_SHORT, STATUS_LABEL } from '../../app/ads/_lib/plans';
import { useAds } from '../../app/ads/_lib/useAds';

/** The list. Links open the plan; "All ad plans" opens the Ads list filtered to this objective. */
export function AdsPlansView({ objectiveId, plans }: { objectiveId: string; plans: AdPlanRow[] }) {
  return (
    <section aria-labelledby="obj-ads" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="obj-ads" className="text-lg font-semibold">Ad plans</h2>
        <a href={`/ads/?objective=${encodeURIComponent(objectiveId)}`} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">All ad plans for this objective</a>
      </div>
      {plans.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">No ad plans are linked to this objective.</p>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {plans.map((p) => (
            <li key={p.id}>
              <a href={`/ads/plan/?id=${encodeURIComponent(p.id)}`} className="flex min-h-11 flex-wrap items-center gap-x-3 rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700">
                <span className="min-w-0 flex-1 break-words font-medium">{p.name || 'Untitled plan'}</span>
                <span className="text-xs text-neutral-600 dark:text-neutral-400">{PLATFORM_SHORT[p.platform]} · {STATUS_LABEL[p.status]}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Ad plans of one objective, from the Ads client (fixtures until the routes are live). A failed load shows nothing. */
export default function AdsPlans({ objectiveId }: { objectiveId: string }) {
  const { ads } = useAds();
  const [plans, setPlans] = useState<AdPlanRow[] | null>(null);
  useEffect(() => {
    let live = true;
    ads.listPlans({ objective: objectiveId }).then((r) => live && setPlans(r), () => undefined);
    return () => { live = false; };
  }, [ads, objectiveId]);
  if (!plans) return null;
  return <AdsPlansView objectiveId={objectiveId} plans={plansForObjective(plans, objectiveId)} />;
}
