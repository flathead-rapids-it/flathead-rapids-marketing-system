'use client';

import Link from 'next/link';
import { useApi } from '../Shell';
import { Banners, CARD, Chips, CompareCaption, CompareToggles, Crumbs, Empty, KpiCard, Load, PAGE, RangeControls, TrendSection, useParams, Value } from './parts';
import OpenOnPlatform from './OpenOnPlatform';
import IdChip from '../IdChip';
import CopyLink from '../CopyLink';
import { notFoundFor } from './parts';
import { breadcrumb, compareValue, isSettling, parseCompare, measureHref, objectTypeName, platformName, qs, rangeSettling, resolveRange, shownScope, type CampaignView } from '../../lib/measure';

const TREND_METRICS = [
  { value: 'views', label: 'Views' },
  { value: 'interactions_std', label: 'Interactions' },
  { value: 'link_clicks', label: 'Link clicks' },
];

/** /measure/campaign/?id=: one campaign's numbers, its platforms as tabs, and its posts and Reels. */
export default function CampaignPage() {
  const api = useApi();
  const { params, set, setMany } = useParams();
  if (!params) return <main className={PAGE} />;
  const id = params.get('id');
  if (!id) return <main className={PAGE}><Empty title="No campaign chosen">Pick one from the Measure page.</Empty><Link href="/measure/" className="min-h-11 underline">Back to Measure</Link></main>;
  // No days, from or to in the URL: the campaign's own flight dates. Otherwise the same choices as the overview.
  const chosen = params.has('days') || params.has('from') || params.has('to');
  const { range, days, custom } = resolveRange({ days: params.get('days'), from: params.get('from'), to: params.get('to') });
  const keep = { days: chosen && !custom ? String(days) : null, from: custom ? range.from : null, to: custom ? range.to : null, platform: params.get('platform'), side: params.get('side') };
  const today = resolveRange({}).range.to;
  return (
    <main className={PAGE}>
      <RangeControls params={params} set={set} setMany={setMany} range={range} days={days} custom={custom} today={today} flight />
      <Load label="Loading the campaign" deps={id + compareValue(parseCompare(params.get('compare'))) + (chosen ? `${range.from}|${range.to}` : 'flight')} minH="min-h-[30rem]" fn={() => api.measureCampaign(id, qs({ compare: compareValue(parseCompare(params.get('compare'))), from: chosen ? range.from : null, to: chosen ? range.to : null }))}
        onError={(e) => notFoundFor('campaign', id, e)}>
        {(c) => <Body c={c} keep={keep} params={params} set={set} />}
      </Load>
    </main>
  );
}

function Body({ c, keep, params, set }: { c: CampaignView; keep: Record<string, string | null>; params: URLSearchParams; set: (k: string, v: string | null) => void }) {
  const tab = params.get('platform') ?? '';
  const setTab = (v: string) => set('platform', v || null);
  const platforms = c.platforms.map((p) => p.platform);
  const compare = parseCompare(params.get('compare'));
  const objects = c.objects.filter((o) => !tab || o.platform === tab);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Crumbs items={breadcrumb({ platform: tab || null, campaign: { id: c.campaign.id, name: c.campaign.name } }, keep)} />
      <h1 className="break-words text-xl font-semibold">{c.campaign.name}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={c.campaign.id} label="Campaign ID" showLabel />
        <CopyLink params={Object.fromEntries(params)} />
      </div>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">{c.range.from} to {c.range.to}</p>
      <CompareToggles compare={compare} onChange={(n) => set('compare', compareValue(n))} />
      <CompareCaption range={c.range} compare={compare} />
      {c.objects_summary.settling > 0 && <Banners items={[{ tone: 'info', text: `Numbers still settling for ${c.objects_summary.settling} ${c.objects_summary.settling === 1 ? 'post' : 'posts'}. Meta can take up to 48 hours to finish counting.` }]} />}
      {c.empty && <Empty title="No numbers yet">The first ones appear about an hour after a post goes live.</Empty>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{c.cards.map((k) => <KpiCard key={k.metric} card={k} settling={rangeSettling(c.range.to)} compare={compare} range={c.range} firstDay={c.first_days?.[k.metric] ?? (c.first_days ? Object.values(c.first_days).sort()[0] : null)} />)}</div>
      {platforms.length > 0 && <Chips label="Platform" value={tab} options={[{ value: '', label: 'All' }, ...platforms.map((p) => ({ value: p, label: platformName(p) }))]} onPick={setTab} />}
      <TrendSection
        metrics={TREND_METRICS} metric={params.get('trend') || 'views'} onMetric={(v) => set('trend', v === 'views' ? null : v)} range={c.range} platform={tab} campaignId={c.campaign.id}
        compare={compare} onCompare={(n) => set('compare', compareValue(n))} settle={rangeSettling(c.range.to)}
      />
      <section aria-label="Posts and Reels" className="grid gap-2">
        <h2 className="text-base font-semibold">Posts and Reels</h2>
        {objects.length === 0 ? <Empty title="No posts with numbers yet" /> : objects.map((o) => (
          <div key={o.object_id} className="min-w-0">
          <Link href={measureHref('object', { id: o.object_id, ...keep, campaign: c.campaign.id })} className={`${CARD} grid min-h-16 gap-1`}>
            <span className="flex justify-between gap-2"><span className="line-clamp-2 min-w-0 break-words font-medium" title={o.title ?? undefined}>{o.title || `${objectTypeName(o.object_type)} on ${platformName(o.platform)}`}</span><Value s={shownScope(o.metrics.views, 'count')} className="shrink-0 font-semibold" /></span>
            <span className="text-xs text-neutral-600 dark:text-neutral-400">{platformName(o.platform)} · {objectTypeName(o.object_type)}{o.settled && !isSettling(o.published_at) ? '' : ' · settling'}</span>
          </Link>
          <OpenOnPlatform platform={o.platform} permalink={o.permalink} className="ml-3" />
          </div>
        ))}
      </section>
    </div>
  );
}
