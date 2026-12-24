'use client';

import type { ReactNode } from 'react';
import NotFound from '../../../components/NotFound';
import PageShell from '../../../components/PageShell';
import { useQueryParam } from '../../../components/useQueryParam';
import { statusOf } from '../../../lib/pageError';
import { useAds, useLoad } from '../_lib/useAds';
import PlanDetail from './PlanDetail';
import PlanEditor, { type CreativeSlotsContext } from './PlanEditor';
import { LoadError, Loading } from './parts';

/** /ads/plan/?id=<plan>[&step=1..4]. With a step and a draft plan it is the editor, else the detail. A missing plan is a clear Not found. */
export default function PlanPage({ creativeSlots }: { creativeSlots?: (ctx: CreativeSlotsContext) => ReactNode }) {
  const { ads } = useAds();
  const [id, , ready] = useQueryParam('id');
  const [step] = useQueryParam('step');
  const one = useLoad(() => (id ? ads.getPlan(id) : Promise.resolve(null)), [ads, id]);

  if (!ready || (id && one.busy && !one.data && !one.error)) return <PageShell><Loading what="the plan" /></PageShell>;
  if (!id) return <PageShell><NotFound what="ad plan" id="(none)" backHref="/ads/" backLabel="Back to ad plans" /></PageShell>;
  if (one.error) {
    const s = statusOf(one.error);
    if (s === 403) return <PageShell><NotFound what="ad plan" id={id} kind="forbidden" backHref="/ads/" backLabel="Back to ad plans" /></PageShell>;
    return <PageShell><LoadError error={one.error} onRetry={one.reload} /></PageShell>;
  }
  if (!one.data) return <PageShell><NotFound what="ad plan" id={id} backHref="/ads/" backLabel="Back to ad plans" onRetry={one.reload} /></PageShell>;
  return step && one.data.plan.status === 'draft'
    ? <PlanEditor detail={one.data} reload={one.reload} creativeSlots={creativeSlots} />
    : <PlanDetail detail={one.data} reload={one.reload} />;
}
