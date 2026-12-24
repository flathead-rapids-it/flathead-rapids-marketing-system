'use client';

import { useEffect, useState } from 'react';
import type { AdFlags, AdPlanRow } from '../../lib/ads-api';
import { adsTodayLines, type AdsTodayLine } from '../../lib/ads-nav';
import { planProblems } from '../../app/ads/_lib/plans';
import { useAds } from '../../app/ads/_lib/useAds';

/** The lines themselves. Quiet: one small row each, no heading, nothing when empty. */
export function AdsLineView({ lines }: { lines: AdsTodayLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Ads" className="grid grid-cols-[minmax(0,1fr)] gap-1 text-sm">
      {lines.map((l) => (
        <li key={l.kind} className="flex flex-wrap items-center gap-x-3 rounded-md border border-neutral-300 px-3 py-1 dark:border-neutral-700">
          <span className="min-w-0 flex-1">{l.text}</span>
          <a href={l.href} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">{l.action}</a>
        </li>
      ))}
    </ul>
  );
}

const isReady = (p: AdPlanRow) => planProblems(p).length === 0;

/** Today's ads line. Fixture data until the ads routes are live (see useAds). A failed load shows nothing. */
export default function AdsLine() {
  const { ads } = useAds();
  const [data, setData] = useState<{ plans: AdPlanRow[]; flags: AdFlags } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([ads.listPlans(), ads.flags()]).then(([plans, flags]) => live && setData({ plans, flags }), () => undefined);
    return () => { live = false; };
  }, [ads]);
  return <AdsLineView lines={data ? adsTodayLines(data.plans, data.flags, isReady) : []} />;
}
