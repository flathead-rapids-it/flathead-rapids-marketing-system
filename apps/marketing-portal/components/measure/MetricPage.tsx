'use client';

import Link from 'next/link';
import { useApi } from '../Shell';
import { Crumbs, Empty, InfoButton, Load, notFoundFor, PAGE, TrendChart, useParams, Value } from './parts';
import { ageText, breadcrumb, measureHref, shown, type Series } from '../../lib/measure';

/** Points for the timeline: the daily rows when there are any, else the snapshots by age. */
export function seriesPoints(s: Series): { period: string; value: number | null; na: boolean }[] {
  if (s.daily.length) return s.daily.map((d) => ({ period: d.day, value: d.availability === 'ok' ? d.value : null, na: d.availability !== 'ok' || d.value === null }));
  return s.snapshots.map((x) => ({ period: x.age_s === null ? x.fetched_at.slice(0, 10) : ageText(x.age_s), value: x.availability === 'ok' ? x.value : null, na: x.availability !== 'ok' || x.value === null }));
}

/** The chart, a table of values and the breakdowns of one metric on one object. */
export function MetricTimeline({ id, metric }: { id: string; metric: string }) {
  const api = useApi();
  return (
    <Load label="Loading the timeline" deps={`${id}:${metric}`} minH="min-h-72" fn={() => api.measureSeries(id, `metric=${encodeURIComponent(metric)}`)} onError={(e) => notFoundFor('post', id, e)}>
      {(s) => (s.empty ? <Empty title="No numbers yet">The first ones appear about an hour after a post goes live.</Empty> : (
        <div className="grid gap-4">
          <TrendChart series={[{ key: 'one', points: seriesPoints(s) }]} unit={s.unit} />
          {s.breakdown.length > 0 && (
            <table className="w-full text-left text-sm">
              <caption className="pb-1 text-left font-medium">Split</caption>
              <tbody>
                {s.breakdown.map((b) => (
                  <tr key={b.dim_key} className="border-b border-neutral-100 dark:border-neutral-900">
                    <td className="py-1 pr-3 break-words">{b.dim_key.replace(/[_;=]/g, ' ')}</td>
                    <td className="py-1 text-right"><Value s={shown(b.value, s.unit, b.availability, b.reason)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </Load>
  );
}

/** /measure/metric/?id=&metric=: one number on one post, over time. */
export default function MetricPage() {
  const { params } = useParams();
  if (!params) return <main className={PAGE} />;
  const id = params.get('id');
  const metric = params.get('metric');
  if (!id || !metric || !/^[a-z0-9_]+$/.test(metric)) return <main className={PAGE}><Empty title="No number chosen">Open a post from Measure, then tap a number.</Empty><Link href="/measure/" className="min-h-11 underline">Back to Measure</Link></main>;
  const keep = { days: params.get('days'), from: params.get('from'), to: params.get('to'), platform: params.get('platform'), side: params.get('side') };
  return (
    <main className={PAGE}>
      <Crumbs items={[...breadcrumb({}, keep), { label: 'Post', href: measureHref('object', { id, ...keep }) }, { label: metric.replace(/_/g, ' ') }]} />
      <h1 className="flex items-center gap-2 break-words text-xl font-semibold">{metric.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())} <InfoButton metric={metric} label={metric.replace(/_/g, ' ')} /></h1>
      <MetricTimeline id={id} metric={metric} />
    </main>
  );
}
