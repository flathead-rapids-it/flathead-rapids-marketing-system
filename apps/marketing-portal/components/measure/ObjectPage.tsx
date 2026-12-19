'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../Shell';
import PostLog from '../PostLog';
import Wait from '../Wait';
import { Banners, CARD, Chips, Crumbs, Empty, H2, InfoIcon, Load, notFoundFor, PAGE, QualityChip, useParams, Value } from './parts';
import OpenOnPlatform from './OpenOnPlatform';
import IdChip from '../IdChip';
import CopyLink from '../CopyLink';
import { MetricTimeline } from './MetricPage';
import { ApiError, type ReelUsage } from '../../lib/api';
import {
  agoText, breadcrumb, groupReadings, isSettling, measureHref, objectTypeName, platformName, shown, type ObjectView,
} from '../../lib/measure';

/** /measure/object/?id=: one post, Reel or ad. Every number shows a value or "—" with the reason. */
export default function ObjectPage() {
  const api = useApi();
  const { params } = useParams();
  if (!params) return <main className={PAGE} />;
  const id = params.get('id');
  if (!id) return <main className={PAGE}><Empty title="No post chosen">Pick one from the Measure page.</Empty><Link href="/measure/" className="min-h-11 underline">Back to Measure</Link></main>;
  const keep = { days: params.get('days'), from: params.get('from'), to: params.get('to'), platform: params.get('platform'), side: params.get('side') };
  return (
    <main className={PAGE}>
      <Load label="Loading the post" deps={id} minH="min-h-[34rem]" fn={() => api.measureObject(id)} onError={(e) => notFoundFor('post', id, e)}>
        {(o) => <Body o={o} keep={keep} params={params} />}
      </Load>
    </main>
  );
}

function Body({ o, keep, params }: { o: ObjectView; keep: Record<string, string | null>; params: URLSearchParams }) {
  const api = useApi();
  const ob = o.object;
  const [metric, setMetric] = useState('views');
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const settling = !ob.settled || isSettling(ob.published_at);
  const campaign = o.links.find((l) => l.target_kind === 'campaign');
  const reelId = o.links.find((l) => l.target_kind === 'reel_render')?.target_id ?? null;
  const title = ob.title || `${objectTypeName(ob.object_type)} on ${platformName(ob.platform)}`;
  const picks = o.metrics.filter((m) => m.availability === 'ok').map((m) => ({ value: m.metric, label: m.label }));

  const refresh = async () => {
    setRefreshing(true); setErr(null); setNote(null);
    try { await api.measureRefresh(ob.id); setNote('Queued. New numbers can take a few minutes.'); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not refresh. Try again.'); }
    finally { setRefreshing(false); }
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Crumbs items={breadcrumb({ platform: keep.platform, campaign: campaign ? { id: campaign.target_id, name: campaign.name ?? 'Campaign' } : null, object: title }, keep)} />
      <div className="grid gap-1">
        <h1 className="break-words text-xl font-semibold">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={ob.id} label="Post ID" showLabel />
          <CopyLink params={Object.fromEntries(params)} />
        </div>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {platformName(ob.platform)} · {objectTypeName(ob.object_type)}{ob.published_at ? ` · posted ${agoText(ob.published_at)}` : ''}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${!settling ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100' : 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'}`}>{settling ? 'Settling' : 'Settled'}</span>
          {!campaign && <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100">Not made in this system</span>}
          <OpenOnPlatform platform={ob.platform} permalink={ob.permalink} />
          {reelId && <Link href={`/reels/view/?id=${encodeURIComponent(reelId)}`} className="flex min-h-11 items-center underline">Open the Reel</Link>}
        </p>
      </div>
      {settling && <Banners items={[{ tone: 'info', text: 'Numbers under 3 days old can still change. Meta can take up to 48 hours to finish counting.' }]} />}
      {(ob.status === 'stalled' || ob.last_error) && <Banners items={[{ tone: 'warn', text: `${platformName(ob.platform)} numbers for this post are not updating. Press Refresh.` }]} />}
      <div className="grid gap-2">
        <button type="button" disabled={refreshing} onClick={refresh} className="min-h-11 w-full rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-50 sm:w-48 dark:border-neutral-700">Refresh numbers</button>
        <div className="min-h-12"><Wait active={refreshing} message="Asking for new numbers" scroll={false} error={err} onRetry={refresh} />{note && !err && <p role="status" className="text-sm">{note}</p>}</div>
      </div>

      {o.empty ? <Empty title="No numbers yet">The first ones appear about an hour after a post goes live.</Empty> : (
        <>
          <section aria-label="Numbers" className="grid gap-4">
            <div className={`${CARD} grid gap-1`}>
              <p className="flex items-center gap-1 text-sm text-neutral-600 dark:text-neutral-400">Engagement rate <InfoIcon metric="engagement_rate" label="Engagement rate" /></p>
              <Value s={shown(o.derived.engagement_rate.value === null ? null : o.derived.engagement_rate.value, 'percent', o.derived.engagement_rate.availability === 'ok' ? 'ok' : 'na', o.derived.engagement_rate.reason)} className="text-2xl font-semibold" showNote />
              {o.derived.engagement_rate.basis && <p className="text-xs text-neutral-500">by {o.derived.engagement_rate.basis}</p>}
            </div>
            {groupReadings(o.metrics).map((g) => (
              <div key={g.label}>
                <H2>{g.label}</H2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                  {g.items.map((m) => (
                    <div key={m.metric} className="relative min-w-0">
                      {/* the info button is a sibling of the link: a button inside a link is not valid and not reachable by keyboard */}
                      <Link href={measureHref('metric', { id: ob.id, metric: m.metric, ...keep })} className={`${CARD} grid h-full min-h-24 content-start gap-1`}>
                        <span className="flex items-center gap-1 pr-6 text-sm text-neutral-600 dark:text-neutral-400"><span>{m.label}</span><QualityChip q={m.quality} /></span>
                        <Value s={shown(m.value, m.metric === 'frequency' ? 'times' : m.unit, m.availability, m.reason, m.currency)} className="text-xl font-semibold" showNote />
                        <span className="block min-h-4 text-xs text-amber-800 dark:text-amber-300">{settling && m.availability === 'ok' ? 'settling' : ''}</span>
                      </Link>
                      <span className="absolute right-3 top-3"><InfoIcon metric={m.metric} label={m.label} /></span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>
          <section aria-label="Timeline">
            <H2>Over time</H2>
            {picks.length > 0 && <Chips label="Metric" value={picks.some((p) => p.value === metric) ? metric : picks[0].value} options={picks} onPick={setMetric} />}
            <div className="mt-3"><MetricTimeline id={ob.id} metric={picks.some((p) => p.value === metric) ? metric : picks[0]?.value ?? 'views'} /></div>
          </section>
        </>
      )}
      {reelId && <ReelLog reelId={reelId} />}
    </div>
  );
}

/** The existing Post log for a Reel: which channel, when, test run or real. */
function ReelLog({ reelId }: { reelId: string }) {
  const api = useApi();
  const [usage, setUsage] = useState<ReelUsage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    setState('loading');
    api.reelUsage(reelId)
      .then((r) => { if (live) { setUsage(r.data); setState('ready'); } })
      .catch((e) => { if (live) setState(e instanceof ApiError && (e.status === 404 || e.status === 501) ? 'unavailable' : 'error'); });
    return () => { live = false; };
  }, [api, reelId, tries]);
  return <PostLog usage={usage} state={state} onRetry={retry} />;
}
