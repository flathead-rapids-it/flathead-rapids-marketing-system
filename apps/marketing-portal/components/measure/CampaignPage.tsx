'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '../Shell';
import { Banners, CARD, Chips, Crumbs, Empty, KpiCard, Load, PAGE, useParams, Value } from './parts';
import { breadcrumb, isSettling, measureHref, objectTypeName, platformName, qs, rangeSettling, shownScope, type CampaignView } from '../../lib/measure';

/** /measure/campaign/?id=: one campaign's numbers, its platforms as tabs, and its posts and Reels. */
export default function CampaignPage() {
  const api = useApi();
  const { params } = useParams();
  if (!params) return <main className={PAGE} />;
  const id = params.get('id');
  if (!id) return <main className={PAGE}><Empty title="No campaign chosen">Pick one from the Measure page.</Empty><Link href="/measure/" className="min-h-11 underline">Back to Measure</Link></main>;
  const keep = { days: params.get('days'), from: params.get('from'), to: params.get('to'), platform: params.get('platform'), side: params.get('side') };
  return (
    <main className={PAGE}>
      <Load label="Loading the campaign" deps={id} minH="min-h-[30rem]" fn={() => api.measureCampaign(id, qs({ compare: 'prev' }))}>
        {(c) => <Body c={c} keep={keep} />}
      </Load>
    </main>
  );
}

function Body({ c, keep }: { c: CampaignView; keep: Record<string, string | null> }) {
  const [tab, setTab] = useState(keep.platform ?? '');
  const platforms = c.platforms.map((p) => p.platform);
  const objects = c.objects.filter((o) => !tab || o.platform === tab);
  return (
    <div className="grid gap-4">
      <Crumbs items={breadcrumb({ platform: tab || null, campaign: { id: c.campaign.id, name: c.campaign.name } }, keep)} />
      <h1 className="break-words text-xl font-semibold">{c.campaign.name}</h1>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">{c.range.from} to {c.range.to}</p>
      {c.objects_summary.settling > 0 && <Banners items={[{ tone: 'info', text: `Numbers still settling for ${c.objects_summary.settling} ${c.objects_summary.settling === 1 ? 'post' : 'posts'}. Meta can take up to 48 hours to finish counting.` }]} />}
      {c.empty && <Empty title="No numbers yet">The first ones appear about an hour after a post goes live.</Empty>}
      <div className="grid grid-cols-2 gap-3">{c.cards.map((k) => <KpiCard key={k.metric} card={k} settling={rangeSettling(c.range.to)} />)}</div>
      {platforms.length > 0 && <Chips label="Platform" value={tab} options={[{ value: '', label: 'All' }, ...platforms.map((p) => ({ value: p, label: platformName(p) }))]} onPick={setTab} />}
      <section aria-label="Posts and Reels" className="grid gap-2">
        <h2 className="text-base font-semibold">Posts and Reels</h2>
        {objects.length === 0 ? <Empty title="No posts with numbers yet" /> : objects.map((o) => (
          <Link key={o.object_id} href={measureHref('object', { id: o.object_id, ...keep, campaign: c.campaign.id })} className={`${CARD} grid min-h-16 gap-1`}>
            <span className="flex justify-between gap-2"><span className="line-clamp-2 min-w-0 break-words font-medium" title={o.title ?? undefined}>{o.title || `${objectTypeName(o.object_type)} on ${platformName(o.platform)}`}</span><Value s={shownScope(o.metrics.views, 'count')} className="shrink-0 font-semibold" /></span>
            <span className="text-xs text-neutral-600 dark:text-neutral-400">{platformName(o.platform)} · {objectTypeName(o.object_type)}{o.settled && !isSettling(o.published_at) ? '' : ' · settling'}</span>
          </Link>
        ))}
      </section>
    </div>
  );
}
