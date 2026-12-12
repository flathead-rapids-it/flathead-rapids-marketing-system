'use client';

import Link from 'next/link';
import { useApi } from '../Shell';
import {
  BarRows, Banners, Chips, CompareCaption, CompareToggles, Crumbs, CARD, Empty, H2, InfoIcon, KpiCard, Load, MetricLabel, PAGE, RangeControls, TrendSection, useParams, Value,
} from './parts';
import OpenOnPlatform from './OpenOnPlatform';
import AudienceSection from './AudienceSection';
import ReachPerPost from './ReachPerPost';
import {
  ageText, breadcrumb, compareValue, parseCompare, rangeSettling, freshnessView, isSettling, measureHref, objectTypeName, platformName, qs, resolveRange, shown, shownScope,
  type Freshness, type Overview as OverviewData,
} from '../../lib/measure';

const TREND_METRICS = [
  { value: 'views', label: 'Views' },
  { value: 'reach', label: 'Reach' },
  { value: 'interactions_std', label: 'Interactions' },
  { value: 'net_follows', label: 'Followers' },
  { value: 'link_clicks', label: 'Link clicks' },
];
const TOP_METRICS = [
  { value: 'views', label: 'Views' },
  { value: 'interactions_std', label: 'Interactions' },
  { value: 'link_clicks', label: 'Link clicks' },
];

/** /measure/: all platforms at the top, then a platform filter that follows you down the pages. */
export default function Overview() {
  const api = useApi();
  const { params, set, setMany } = useParams();
  if (!params) return <main className={PAGE}><h1 className="text-xl font-semibold">Measure</h1></main>;

  const { range, days, custom } = resolveRange({ days: params.get('days'), from: params.get('from'), to: params.get('to') });
  const compare = parseCompare(params.get('compare'));
  const cmp = compareValue(compare);
  const platform = params.get('platform') || '';
  const side = params.get('side') || '';
  const trend = params.get('trend') || 'views';
  const top = params.get('top') || 'views';
  const worst = params.get('order') === 'worst';
  const today = resolveRange({}).range.to;
  const base = { from: range.from, to: range.to, platform, side };
  const keep = { days: custom ? null : days, from: custom ? range.from : null, to: custom ? range.to : null, platform, side };
  const key = JSON.stringify(base);

  return (
    <main className={PAGE}>
      <div className="grid gap-3">
        <Crumbs items={breadcrumb({ platform: platform || null }, {})} />
        <h1 className="text-xl font-semibold">Measure</h1>
        <RangeControls params={params} set={set} setMany={setMany} range={range} days={days} custom={custom} today={today} />
        <CompareToggles compare={compare} onChange={(c) => set('compare', compareValue(c))} />
        <CompareCaption range={range} compare={compare} />
      </div>

      <Load label="Loading your numbers" deps="fresh" minH="min-h-16" fn={() => api.measureFreshness()}>
        {(f: Freshness) => <FreshnessBlock f={f} platform={platform} onPlatform={(p) => set('platform', p || null)} />}
      </Load>

      <Load label="Loading your numbers" deps={key + cmp} minH="min-h-[22rem]" fn={() => api.measureOverview(qs({ ...base, compare: cmp }))}>
        {(o: OverviewData) => (
          <div className="grid gap-4">
            {o.cards.some((c) => c.metric === 'spend') && (
              <Chips label="Organic or paid" value={side} options={[{ value: '', label: 'All' }, { value: 'organic', label: 'Organic' }, { value: 'paid', label: 'Paid' }]} onPick={(v) => set('side', v || null)} />
            )}
            {o.empty && (
              <Empty title="No numbers yet">
                The first ones appear about an hour after a post goes live. <Link href="/objectives/" className="underline">Go to Objectives</Link>
              </Empty>
            )}
            {o.objects.settling > 0 && <Banners items={[{ tone: 'info', text: `Numbers still settling for ${o.objects.settling} ${o.objects.settling === 1 ? 'post' : 'posts'}. Meta can take up to 48 hours to finish counting.` }]} />}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {o.cards.map((c) => <KpiCard key={c.metric} card={c} settling={rangeSettling(o.range.to)} compare={compare} range={o.range} firstDay={o.first_days?.[c.metric] ?? (o.first_days ? Object.values(o.first_days).sort()[0] : null)} />)}
            </div>
            {o.unlinked_objects > 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">{o.unlinked_objects} other {o.unlinked_objects === 1 ? 'post was' : 'posts were'} not made in this system. They are listed under Other posts.</p>}
          </div>
        )}
      </Load>

      <AudienceSection from={range.from} to={range.to} platform={platform} />

      <ReachPerPost from={range.from} to={range.to} platform={platform} keep={keep} />

      <TrendSection
        metrics={TREND_METRICS} metric={trend} onMetric={(v) => set('trend', v === 'views' ? null : v)} range={range} platform={platform}
        compare={compare} onCompare={(c) => set('compare', compareValue(c))} settle={rangeSettling(range.to)}
      />

      {!platform && (
        <section aria-label="By channel">
          <H2>By channel</H2>
          <Load label="Loading channels" deps={key + 'plat'} minH="min-h-28" fn={() => api.measureBreakdown(qs({ by: 'platform', metrics: 'views', from: range.from, to: range.to, side }))}>
            {(b) => (b.empty ? <Empty title="No channels with numbers yet" /> : (
              <BarRows unit="count" onPick={(k) => set('platform', k)} rows={b.rows.map((r) => ({ key: r.key, label: platformName(r.key), scope: r.metrics.views ?? null }))} />
            ))}
          </Load>
        </section>
      )}

      <section aria-label="By campaign">
        <H2>By campaign</H2>
        <Load label="Loading campaigns" deps={key + 'camp'} minH="min-h-28" fn={() => api.measureBreakdown(qs({ by: 'campaign', metrics: 'views,interactions_std,link_clicks', from: range.from, to: range.to, platform, side }))}>
          {(b) => (b.empty ? <Empty title="No campaign numbers yet" /> : (
            <div>
              {/* phones: one card per campaign, name first, then three labelled numbers */}
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:hidden">
                {b.rows.map((r) => (
                  <li key={r.key} className={`${CARD} grid gap-2`}>
                    {r.key === 'unlinked' ? <span className="font-medium">{r.label}</span> : <Link href={measureHref('campaign', { ...keep, id: r.key })} className="flex min-h-11 items-center font-medium underline">{r.label}</Link>}
                    <dl className="grid grid-cols-3 gap-2 text-sm">
                      {([['views', 'Views'], ['interactions_std', 'Actions'], ['link_clicks', 'Clicks']] as const).map(([m, l]) => (
                        <div key={m} className="min-w-0"><dt className="text-xs text-neutral-600 dark:text-neutral-400">{l}</dt><dd className="font-semibold"><Value s={shownScope(r.metrics[m], 'count')} /></dd></div>
                      ))}
                    </dl>
                  </li>
                ))}
              </ul>
              <table className="hidden w-full table-fixed text-left text-sm sm:table">
                <thead><tr className="border-b border-neutral-200 align-top dark:border-neutral-800"><th className="w-2/5 py-1 pr-2 font-medium">Campaign</th><th className="py-1 pr-2 text-right font-medium"><MetricLabel metric="views" label="Views" /></th><th className="py-1 pr-2 text-right font-medium"><MetricLabel metric="interactions_std" label="Actions" /></th><th className="py-1 text-right font-medium"><MetricLabel metric="link_clicks" label="Clicks" /></th></tr></thead>
                <tbody>
                  {b.rows.map((r) => (
                    <tr key={r.key} className="border-b border-neutral-100 dark:border-neutral-900">
                      <td className="py-1 pr-2" title={r.label}>{r.key === 'unlinked' ? r.label : <Link href={measureHref('campaign', { ...keep, id: r.key })} className="flex min-h-11 items-center underline">{r.label}</Link>}</td>
                      <td className="py-1 pr-2 text-right"><Value s={shownScope(r.metrics.views, 'count')} /></td>
                      <td className="py-1 pr-2 text-right"><Value s={shownScope(r.metrics.interactions_std, 'count')} /></td>
                      <td className="py-1 text-right"><Value s={shownScope(r.metrics.link_clicks, 'count')} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </Load>
      </section>

      <section aria-label="Reels, photos and video">
        <H2>Reels, photos and video</H2>
        <Load label="Loading the comparison" deps={key + 'type'} minH="min-h-28" fn={() => api.measureBreakdown(qs({ by: 'object_type', metrics: 'views,interactions_std', from: range.from, to: range.to, platform, side }))}>
          {(b) => (b.empty ? <Empty title="No numbers yet" /> : (
            <div>
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:hidden">
                {b.rows.map((r) => (
                  <li key={r.key} className={`${CARD} grid gap-2`}>
                    <span className="font-medium">{objectTypeName(r.key)}</span>
                    <dl className="grid grid-cols-3 gap-2 text-sm">
                      <div className="min-w-0"><dt className="text-xs text-neutral-600 dark:text-neutral-400">Posts</dt><dd className="font-semibold">{r.n_objects}</dd></div>
                      <div className="min-w-0"><dt className="text-xs text-neutral-600 dark:text-neutral-400"><MetricLabel metric="views" label="Views" /></dt><dd className="font-semibold"><Value s={shownScope(r.metrics.views, 'count')} /></dd></div>
                      <div className="min-w-0"><dt className="text-xs text-neutral-600 dark:text-neutral-400"><MetricLabel metric="interactions_std" label="Actions" /></dt><dd className="font-semibold"><Value s={shownScope(r.metrics.interactions_std, 'count')} /></dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
              <table className="hidden w-full table-fixed text-left text-sm sm:table">
                <thead><tr className="border-b border-neutral-200 align-top dark:border-neutral-800"><th className="w-2/5 py-1 pr-2 font-medium">Type</th><th className="py-1 pr-2 text-right font-medium">Posts</th><th className="py-1 pr-2 text-right font-medium"><MetricLabel metric="views" label="Views" /></th><th className="py-1 text-right font-medium"><MetricLabel metric="interactions_std" label="Actions" /></th></tr></thead>
                <tbody>
                  {b.rows.map((r) => (
                    <tr key={r.key} className="border-b border-neutral-100 dark:border-neutral-900">
                      <td className="py-2 pr-2">{objectTypeName(r.key)}</td>
                      <td className="py-2 pr-2 text-right">{r.n_objects}</td>
                      <td className="py-2 pr-2 text-right"><Value s={shownScope(r.metrics.views, 'count')} /></td>
                      <td className="py-2 text-right"><Value s={shownScope(r.metrics.interactions_std, 'count')} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">Totals for the chosen days. Per-post figures need a few more weeks of data.</p>
            </div>
          ))}
        </Load>
      </section>

      <section aria-label="Top posts">
        <H2>{worst ? 'Bottom posts' : 'Top posts'} <InfoIcon metric={top} label={TOP_METRICS.find((m) => m.value === top)?.label ?? top} /></H2>
        <div className="grid gap-2">
          <Chips label="Show" value={worst ? 'worst' : 'best'} options={[{ value: 'best', label: 'Top' }, { value: 'worst', label: 'Bottom' }]} onPick={(v) => set('order', v === 'worst' ? 'worst' : null)} />
          <Chips label="Rank by" value={top} options={TOP_METRICS} onPick={(v) => set('top', v === 'views' ? null : v)} />
        </div>
        <div className="mt-3">
          <Load label="Loading top posts" deps={key + top + worst} minH="min-h-40" fn={() => api.measureTop(qs({ metric: top, from: range.from, to: range.to, platform, side, limit: 5, order: worst ? 'asc' : null }))}>
            {(t) => (t.items.length === 0 ? <Empty title="No posts with this number yet">{t.unavailable > 0 ? `${t.unavailable} ${t.unavailable === 1 ? 'post does' : 'posts do'} not report it.` : undefined}</Empty> : (
              <ol className="grid grid-cols-[minmax(0,1fr)] gap-2 xl:grid-cols-2">
                {t.items.map((i) => (
                  <li key={i.object_id} className="min-w-0">
                    <Link href={measureHref('object', { id: i.object_id, ...keep })} className={`${CARD} flex min-h-16 items-center gap-3`}>
                      {i.thumbnail && /^https:\/\//.test(i.thumbnail) ? <img src={i.thumbnail} alt="" className="size-12 shrink-0 rounded object-cover" /> : <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded bg-neutral-100 dark:bg-neutral-900">{objectTypeName(i.object_type)[0]}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 break-words font-medium" title={i.title ?? undefined}>{i.title || `${objectTypeName(i.object_type)} on ${platformName(i.platform)}`}</span>
                        <span className="block text-xs text-neutral-600 dark:text-neutral-400">{platformName(i.platform)} · {objectTypeName(i.object_type)}{i.age_s !== null ? ` · ${ageText(i.age_s)} ago` : ''}{isSettling(i.published_at) && <span className="text-amber-800 dark:text-amber-300"> · settling</span>}</span>
                      </span>
                      <Value s={shown(i.value, t.unit, i.availability)} className="shrink-0 font-semibold" />
                    </Link>
                    <OpenOnPlatform platform={i.platform} permalink={i.permalink} className="ml-3" />
                  </li>
                ))}
              </ol>
            ))}
          </Load>
        </div>
      </section>

      <section aria-label="Best time to post">
        <H2>Best time to post</H2>
        <Load label="Loading best times" deps={platform + 'best'} minH="min-h-28" fn={() => api.measureBestTimes(qs({ platform }))}>
          {(b) => {
            if (!b.enough) return <Empty title={`Not enough posts yet (${b.posts} of ${b.min_posts})`}>Best times show once there are enough posts to compare.</Empty>;
            const max = Math.max(1, ...b.cells.map((c) => c.median ?? 0));
            const at = new Map(b.cells.map((c) => [`${c.dow}:${c.hour}`, c]));
            return (
              <div className="grid gap-1" role="img" aria-label="Median views by day and hour, Denver time">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, dow) => (
                  <div key={d} className="flex items-center gap-1"><span className="w-8 text-xs">{d}</span>
                    <div className="grid flex-1 grid-cols-24 gap-px" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
                      {Array.from({ length: 24 }, (_, h) => { const c = at.get(`${dow}:${h}`); return <span key={h} className="h-5 rounded-sm bg-neutral-100 dark:bg-neutral-900" style={c?.median ? { background: `rgba(37,99,235,${0.15 + 0.85 * (c.median / max)})` } : undefined} />; })}
                    </div>
                  </div>
                ))}
                <p className="text-xs text-neutral-600 dark:text-neutral-400">Denver time, hours 0 to 23. Darker means more views.</p>
              </div>
            );
          }}
        </Load>
      </section>
    </main>
  );
}

function FreshnessBlock({ f, platform, onPlatform }: { f: Freshness; platform: string; onPlatform: (p: string) => void }) {
  const v = freshnessView(f);
  const platforms = [...new Set(f.accounts.map((a) => a.platform))];
  return (
    <div className="grid gap-2">
      <p className="min-h-6 text-sm text-neutral-600 dark:text-neutral-400">{v.line}</p>
      <Banners items={v.banners} />
      {platforms.length > 0 && <Chips label="Platform" value={platform} options={[{ value: '', label: 'All' }, ...platforms.map((p) => ({ value: p, label: platformName(p) }))]} onPick={onPlatform} />}
    </div>
  );
}
