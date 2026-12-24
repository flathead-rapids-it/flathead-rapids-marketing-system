'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import IdChip from '../../../components/IdChip';
import { useQueryParam } from '../../../components/useQueryParam';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { PLATFORMS } from '../../../lib/ads-api';
import { geoSummary, money, PLATFORM_SHORT, readFilters, spendPct, spendLevel, STATUS_LABEL, STATUSES } from '../_lib/plans';
import { useAds, useLoad } from '../_lib/useAds';
import { AdsPage, Bar, card, field, Loading, LoadError, muted, StatusChip } from './parts';

export default function AdsList() {
  const { ads, me } = useAds();
  const router = useRouter();
  const [platform, setPlatform] = useQueryParam('platform');
  const [status, setStatus] = useQueryParam('status');
  const [objective] = useQueryParam('objective');
  const filters = readFilters({ platform, status, objective });
  const list = useLoad(() => ads.listPlans(filters), [ads, filters.platform, filters.status, filters.objective]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const staff = me.roles.includes('admin') || me.roles.includes('marketing_manager');

  async function newPlan() {
    setBusy(true); setErr(null);
    try {
      const p = await ads.createDraft();
      router.push(`/ads/plan/?id=${encodeURIComponent(p.id)}&step=1`);
    } catch (e) { setErr(msg(e, 'The plan could not be started. Try again.')); setBusy(false); }
  }

  const rows = list.data ?? [];
  const filtered = !!(filters.platform || filters.status || filters.objective);
  return (
    <AdsPage title="Ad plans" linkParams={{ platform: filters.platform, status: filters.status, objective: filters.objective }}
      actions={<BusyButton busy={busy} busyLabel="Starting…" disabled={!staff} onClick={newPlan}>New plan</BusyButton>}>
      {err && <Alert>{err}</Alert>}
      <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4" role="group" aria-label="Filters">
        <label className="grid gap-1 text-sm"><span className="font-medium">Platform</span>
          <select className={field} value={filters.platform ?? ''} onChange={(e) => setPlatform(e.target.value || null)}>
            <option value="">All platforms</option>
            {PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_SHORT[p]}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm"><span className="font-medium">State</span>
          <select className={field} value={filters.status ?? ''} onChange={(e) => setStatus(e.target.value || null)}>
            <option value="">All states</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        {filtered && <div className="flex items-end"><button type="button" className="min-h-11 rounded-md border border-neutral-300 px-4 font-medium dark:border-neutral-700" onClick={() => { setPlatform(null); setStatus(null); }}>Clear filters</button></div>}
      </div>
      {objective && !list.busy && <p className={`text-sm ${muted}`}>Showing plans for one objective.</p>}
      {list.busy && !list.data ? <Loading what="ad plans" /> : list.error ? <LoadError error={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <p className={`${card} ${muted}`}>{filtered ? 'No plans match these filters.' : 'No ad plans yet. Press New plan to write the first one. Nothing is sent to any platform until a plan is approved, created paused and put live.'}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Ad plans">
          {rows.map((p) => {
            const pct = spendPct(p.spent_cents, p.max_total_cents);
            return (
              <li key={p.id} className={card}>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip status={p.status} />
                  <span className="rounded-full border border-neutral-300 px-3 text-xs font-semibold leading-6 dark:border-neutral-700">{PLATFORM_SHORT[p.platform]}</span>
                  <span className="rounded-full border border-neutral-300 px-3 text-xs leading-6 dark:border-neutral-700">{p.env === 'sandbox' ? 'Test account' : 'Real account'}</span>
                </div>
                <h2 className="text-base font-semibold"><Link href={`/ads/plan/?id=${encodeURIComponent(p.id)}`} className="inline-flex min-h-11 items-center underline">{p.name || 'Untitled plan'}</Link></h2>
                <p className="text-sm">{geoSummary(p.geo)}</p>
                <p className={`text-sm ${muted}`}>
                  {p.budget.kind === 'daily' ? `${money(p.budget.amount_cents)} a day` : `${money(p.budget.amount_cents)} total`}, limit {money(p.max_total_cents)}
                  {p.objective_name ? `. For: ${p.objective_name}` : ''}
                </p>
                {p.status !== 'draft' && <div className="grid gap-1"><Bar pct={pct} level={spendLevel(pct)} /><span className={`text-xs ${muted}`}>Spent {money(p.spent_cents)} of {money(p.max_total_cents)}</span></div>}
                <div className="flex flex-wrap items-center gap-2"><IdChip id={p.id} label="Plan ID" /></div>
              </li>
            );
          })}
        </ul>
      )}
    </AdsPage>
  );
}
