'use client';

import Link from 'next/link';
import IdChip from '../../../components/IdChip';
import { money, spendLevel, spendPct } from '../_lib/plans';
import { useAds, useLoad } from '../_lib/useAds';
import { AdsPage, Bar, card, LoadError, Loading, muted } from './parts';

/** /ads/spend/: this month against the global cap, then per account and per plan. Spend lags the platforms; the hard stop is set at the platform. */
export default function SpendPage() {
  const { ads } = useAds();
  const s = useLoad(() => ads.spend(), [ads]);
  const d = s.data;
  const pct = d ? spendPct(d.total_cents, d.cap_cents) : 0;
  return (
    <AdsPage title="Spend and caps" linkParams={{}}>
      {s.busy && !d ? <Loading what="spend" /> : s.error ? <LoadError error={s.error} onRetry={s.reload} /> : d && (
        <>
          <section className={card} aria-label="This month">
            <h2 className="text-base font-semibold">This month ({d.month})</h2>
            <Bar pct={pct} level={spendLevel(pct)} />
            <p className="text-sm">Spent {money(d.total_cents)} of the monthly cap {money(d.cap_cents)}{d.cap_cents === 0 ? ' (a cap of $0 means nothing may be spent)' : ` (${pct}%)`}</p>
            <p className={`text-sm ${muted}`}>Spend is imported from the platforms and can be late. Each plan also has a hard limit set at the platform.</p>
          </section>
          <section className={card} aria-label="Accounts">
            <h2 className="text-base font-semibold">By ad account</h2>
            {d.accounts.length === 0 ? <p className={`text-sm ${muted}`}>No ad accounts yet.</p> : (
              <ul className="grid gap-3">
                {d.accounts.map((a) => {
                  const p = spendPct(a.cents, a.cap_cents);
                  return (
                    <li key={a.account_id} className="grid gap-1">
                      <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{a.name}</span><IdChip id={a.account_id} label="Account ID" /></div>
                      {a.cap_cents != null ? <><Bar pct={p} level={spendLevel(p)} /><span className="text-sm">{money(a.cents)} of {money(a.cap_cents)} a month ({p}%)</span></> : <span className={`text-sm ${muted}`}>{money(a.cents)}. No monthly cap set for this account.</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section className={card} aria-label="Plans">
            <h2 className="text-base font-semibold">By plan</h2>
            {d.plans.length === 0 ? <p className={`text-sm ${muted}`}>No plan has spent anything yet.</p> : (
              <ul className="grid gap-3">
                {d.plans.map((p) => {
                  const x = spendPct(p.cents, p.max_total_cents);
                  return (
                    <li key={p.plan_id} className="grid gap-1">
                      <Link href={`/ads/plan/?id=${encodeURIComponent(p.plan_id)}`} className="inline-flex min-h-11 items-center font-medium underline">{p.name}</Link>
                      <Bar pct={x} level={spendLevel(x)} />
                      <span className="text-sm">{money(p.cents)} of its limit {money(p.max_total_cents)} ({x}%)</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </AdsPage>
  );
}
