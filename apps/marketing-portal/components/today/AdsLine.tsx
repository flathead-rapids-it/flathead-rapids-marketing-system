'use client';

import { useEffect, useState } from 'react';
import type { AdFlags, AdPlanRow } from '../../lib/ads-api';
import { adsTodayLines, type AdsTodayLine } from '../../lib/ads-nav';
import { canSend } from '../../app/ads/_lib/creative-slots';
import { useAds } from '../../app/ads/_lib/useAds';
import { sourceFor } from '../creatives/source';
import { useApi } from '../Shell';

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

/** Today's ads line. Fixture data until the ads routes are live (see useAds). A failed load shows nothing.
 * "Waiting for approval" counts only plans whose Send for approval is on in the editor (canSend), not just plans with no field problems. */
export default function AdsLine() {
  const { ads } = useAds();
  const api = useApi();
  const [data, setData] = useState<{ plans: AdPlanRow[]; flags: AdFlags; ready: Set<string> } | null>(null);
  useEffect(() => {
    let live = true;
    const source = sourceFor(api);
    (async () => {
      const [plans, flags] = await Promise.all([ads.listPlans(), ads.flags()]);
      const ready = new Set<string>();
      for (const p of plans) if (p.status === 'draft' && (await canSend(p, source))) ready.add(p.id);
      if (live) setData({ plans, flags, ready });
    })().catch(() => undefined);
    return () => { live = false; };
  }, [ads, api]);
  return <AdsLineView lines={data ? adsTodayLines(data.plans, data.flags, (p) => data.ready.has(p.id)) : []} />;
}
