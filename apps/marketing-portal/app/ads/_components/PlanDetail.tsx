'use client';

import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { BottomSheet } from '../../../components/BottomSheet';
import IdChip from '../../../components/IdChip';
import { useReveal } from '../../../components/useReveal';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { REVEAL_MARGIN } from '../../../lib/scroll';
import type { AdPlanRow, PlanDetail as Detail, ReadBackUnit } from '../../../lib/ads-api';
import {
  CATEGORY_LABEL, FLOW, flowState, geoSummary, goLiveOk, localFanOut, money, planActions, PLATFORM_NAME, readBackLines, readBackWorst, spendLevel, spendPct, STATUS_LABEL, STATUS_MEANS, whoLine,
  worstCaseCents, type ActionId,
} from '../_lib/plans';
import { useAds, useLoad } from '../_lib/useAds';
import { AdsPage, Bar, card, muted, StatusChip } from './parts';

const when = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const day = (iso: string) => (iso ? new Date(iso).toISOString().slice(0, 10) : '—');

export default function PlanDetail({ detail, reload }: { detail: Detail; reload: () => void }) {
  const { ads, me } = useAds();
  const { plan, refs, audit, readback, cost } = detail;
  const accounts = useLoad(() => ads.accounts(), [ads]);
  const flags = useLoad(() => ads.flags(), [ads, plan.status]);
  const account = accounts.data?.find((a) => a.id === plan.account_id) ?? null;
  const actions = planActions(plan, me, flags.data, account);

  const [busy, setBusy] = useState<ActionId | 'readback' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'go_live' | 'end' | null>(null);
  const [typed, setTyped] = useState('');
  const [changed, setChanged] = useState(0);
  const [checked, setChecked] = useState(0);
  const statusRef = useRef<HTMLElement>(null);
  const readRef = useRef<HTMLElement>(null);
  // A click that changes a section elsewhere brings that section into view (owner rule).
  useReveal(statusRef, changed, { focus: true, block: 'start' });
  useReveal(readRef, checked, { focus: true });

  async function run(id: ActionId) {
    setBusy(id); setErr(null);
    try {
      if (id === 'approve') await ads.approve(plan.id);
      else if (id === 'create') await ads.createPaused(plan.id);
      else if (id === 'go_live') await ads.goLive(plan.id, typed);
      else if (id === 'pause') await ads.pause(plan.id);
      else if (id === 'end') await ads.end(plan.id);
      else if (id === 'reopen') await ads.reopen(plan.id);
      setSheet(null); setTyped('');
      reload();
      setChanged((n) => n + 1);
    } catch (e) { setErr(msg(e, 'That did not work. Nothing was changed that we know of. Reload to see the real state.')); }
    finally { setBusy(null); }
  }
  async function check() {
    setBusy('readback'); setErr(null);
    try { await ads.readBack(plan.id); reload(); setChecked((n) => n + 1); }
    catch (e) { setErr(msg(e, 'The platform could not be read. Try again.')); }
    finally { setBusy(null); }
  }

  const pct = spendPct(plan.spent_cents, plan.max_total_cents);
  const worst = cost?.worst_case_total_cents ?? worstCaseCents(plan, localFanOut(plan));
  const shown = useMemo(() => actions.filter((a) => a.id !== 'edit'), [actions]);
  const edit = actions.find((a) => a.id === 'edit');
  const hasPlatform = refs.length > 0;

  return (
    <AdsPage title={plan.name || 'Untitled plan'} id={plan.id} idLabel="Plan ID" linkParams={{ id: plan.id }}>
      <section ref={statusRef} aria-label="State" className={`${card} ${REVEAL_MARGIN}`} tabIndex={-1}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={plan.status} />
          <span className="text-sm">{PLATFORM_NAME[plan.platform]}</span>
          <span className="rounded-full border border-neutral-300 px-3 text-xs leading-6 dark:border-neutral-700">{plan.env === 'sandbox' ? 'Test account' : 'Real account'}</span>
        </div>
        <p className={`text-sm ${muted}`}>{STATUS_MEANS[plan.status]}</p>
        <ol className="grid gap-1 text-sm" aria-label="Where this plan is">
          {FLOW.map((s) => {
            const state = flowState(plan.status, s);
            return <li key={s} className={state === 'now' ? 'font-semibold' : state === 'done' ? '' : muted}><span aria-hidden>{state === 'done' ? '✓ ' : state === 'now' ? '● ' : '○ '}</span>{STATUS_LABEL[s]}{state === 'now' ? ' (now)' : ''}</li>;
          })}
        </ol>
        <ul className="grid gap-1 text-sm" aria-label="Who did what">{whoLine(plan).map((l) => <li key={l}>{l}</li>)}</ul>
        {plan.last_error && <Alert>{plan.last_error}</Alert>}
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-3">
          {edit && <div><Link href={`/ads/plan/?id=${encodeURIComponent(plan.id)}&step=1`} aria-disabled={!edit.allowed} className={`inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700 ${edit.allowed ? '' : 'pointer-events-none opacity-50'}`}>Edit the plan</Link></div>}
          {shown.map((a) => (
            <div key={a.id} className="grid gap-1">
              <div>
                <BusyButton
                  variant={a.id === 'go_live' || a.id === 'end' ? 'danger' : a.id === 'approve' || a.id === 'create' ? 'primary' : 'secondary'}
                  busy={busy === a.id} busyLabel={`${a.label}…`} disabled={!a.allowed || busy !== null}
                  onClick={() => (a.id === 'go_live' || a.id === 'end' ? (setSheet(a.id), setTyped('')) : run(a.id))}
                >{a.label}</BusyButton>
              </div>
              {a.reason && <p className={`text-sm ${muted}`}>{a.reason}</p>}
            </div>
          ))}
        </div>
      </section>

      <section aria-label="The plan" className={card}>
        <h2 className="text-base font-semibold">The plan</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <Row k="Where it shows" v={geoSummary(plan.geo)} />
          <Row k="Who counts" v={plan.geo.audience_presence === 'people_in_area' ? 'People who are in the area' : 'People in or interested in the area'} />
          <Row k="Special ad categories" v={!plan.special_ad_answered ? 'Not answered yet' : plan.special_ad_categories.length ? plan.special_ad_categories.map((c) => CATEGORY_LABEL[c] ?? c).join(', ') : 'None'} />
          <Row k="Runs" v={`${day(plan.schedule.start_at)} to ${day(plan.schedule.end_at)}`} />
          <Row k="Budget" v={`${money(plan.budget.amount_cents)} ${plan.budget.kind === 'daily' ? 'a day' : 'for the whole run'}`} />
          <Row k="Most it may spend" v={money(plan.max_total_cents)} />
          <Row k="Worst case" v={`${money(worst)}${cost && cost.fan_out_count > 1 ? ` (${cost.fan_out_count} ad sets)` : ''}`} />
          <Row k="Link" v={plan.creative.landing_url || '—'} />
        </dl>
        {cost?.warnings.map((w) => <p key={w} className="text-sm text-amber-800 dark:text-amber-300">{w}</p>)}
      </section>

      <section aria-label="At the platform" className={card}>
        <h2 className="text-base font-semibold">At the platform</h2>
        {!hasPlatform ? <p className={`text-sm ${muted}`}>Nothing has been created at the platform yet.</p> : (
          <ul className="grid gap-2">
            {refs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{r.ref_type}</span><span className={muted}>{r.state}</span>
                <IdChip id={r.platform_id} label={`${r.ref_type} ID`} length={Math.max(r.platform_id.length, 1)} />
                {r.name && <span className={`min-w-0 ${muted}`}>{r.name}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section ref={readRef} aria-label="Read back" className={`${card} ${REVEAL_MARGIN}`} tabIndex={-1}>
        <h2 className="text-base font-semibold">What the platform really holds</h2>
        <p className={`text-sm ${muted}`}>We ask the platform what places it stored and compare them with the places you approved.</p>
        {readback ? <ReadBackView units={readback} /> : <p className={`text-sm ${muted}`}>{hasPlatform ? 'Not checked yet.' : 'Available after the plan is created at the platform.'}</p>}
        <div><BusyButton variant="secondary" busy={busy === 'readback'} busyLabel="Reading the platform…" disabled={!hasPlatform || busy !== null} onClick={check}>Check at the platform now</BusyButton></div>
      </section>

      <section aria-label="Spend" className={card}>
        <h2 className="text-base font-semibold">Spend</h2>
        <Bar pct={pct} level={spendLevel(pct)} />
        <p className="text-sm">Spent {money(plan.spent_cents)} of {money(plan.max_total_cents)} ({pct}%)</p>
        <p className={`text-sm ${muted}`}>Spend is imported from the platform and can lag. The hard stop is set at the platform itself.</p>
      </section>

      <section aria-label="Log" className={card}>
        <h2 className="text-base font-semibold">Log</h2>
        {audit.length === 0 ? <p className={`text-sm ${muted}`}>Nothing logged yet.</p> : (
          <ol className="grid gap-2 text-sm">
            {[...audit].reverse().map((a) => <li key={a.id}><span className={muted}>{when(a.at)}</span> {a.actor}: {a.action}{a.result && a.result !== 'ok' ? ` (${a.result})` : ''}</li>)}
          </ol>
        )}
      </section>

      {sheet === 'go_live' && (
        <BottomSheet label="Go live" onClose={() => setSheet(null)}>
          <h2 className="text-lg font-semibold">Put this plan live?</h2>
          <p>It will be able to spend up to {money(worst)} at {PLATFORM_NAME[plan.platform]}{plan.env === 'sandbox' ? ' (test account)' : ' (REAL account)'}. Type the plan ID to confirm.</p>
          <p className="text-sm">Plan ID: <code className="font-mono font-semibold">{plan.id.replace(/-/g, '').slice(0, 8).toUpperCase()}</code></p>
          <label className="grid gap-1 text-sm"><span className="font-medium">Type the plan ID</span>
            <input className="min-h-11 rounded-md border border-neutral-300 px-2 font-mono dark:border-neutral-700 dark:bg-neutral-900" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoComplete="off" /></label>
          {err && <Alert>{err}</Alert>}
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="danger" busy={busy === 'go_live'} busyLabel="Going live…" disabled={!goLiveOk(typed, plan.id)} onClick={() => run('go_live')}>Go live</BusyButton>
            <BusyButton variant="secondary" onClick={() => setSheet(null)}>Cancel</BusyButton>
          </div>
        </BottomSheet>
      )}
      {sheet === 'end' && (
        <BottomSheet label="End plan" initialFocus="last" onClose={() => setSheet(null)}>
          <h2 className="text-lg font-semibold">End this plan?</h2>
          <p>It stops for good and cannot be started again. Spend so far stays on record.</p>
          {err && <Alert>{err}</Alert>}
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="danger" busy={busy === 'end'} busyLabel="Ending…" onClick={() => run('end')}>End plan</BusyButton>
            <BusyButton variant="secondary" onClick={() => setSheet(null)}>Cancel</BusyButton>
          </div>
        </BottomSheet>
      )}
    </AdsPage>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div><dt className={muted}>{k}</dt><dd className="font-medium">{v}</dd></div>;
}

function ReadBackView({ units }: { units: ReadBackUnit[] }) {
  const worst = readBackWorst(units);
  return (
    <div className="grid gap-2">
      {worst === 'wide' && <Alert>The platform holds MORE than you approved. Do not put this live. Pause it and fix the places.</Alert>}
      {worst === 'ok' && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-200">✓ Everything matches what you approved.</p>}
      <ul className="grid gap-2">
        {units.map((u) => (
          <li key={u.unit_key} className="grid gap-1 rounded-md border border-neutral-300 p-3 text-sm dark:border-neutral-700">
            <span className="font-medium">{u.match ? '✓ Match' : u.unexpected.length ? '✕ Wider than approved' : '≈ Differs'}: {u.name}</span>
            {readBackLines(u).map((l) => <span key={l}>{l}</span>)}
            <span className={muted}>Checked {when(u.checked_at)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export type { AdPlanRow };
