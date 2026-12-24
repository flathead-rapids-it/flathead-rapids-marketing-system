'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import GeoPicker from '../../../components/ads/geo/GeoPicker';
import { fixtureResolver, fixtureSupport } from '../../../components/ads/geo/geoFixtures';
import { GEO_KINDS, type GeoKind, type GeoTargeting, type GeoUi } from '../../../components/ads/geo/types';
import { useQueryParam } from '../../../components/useQueryParam';
import { useReveal } from '../../../components/useReveal';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { setParams } from '../../../lib/deeplink';
import { REVEAL_MARGIN } from '../../../lib/scroll';
import { SPECIAL_CATEGORIES, type AdPlanRow, type PlanDetail, type SpecialCategory } from '../../../lib/ads-api';
import {
  CATEGORY_LABEL, dollarsText, geoSummary, localFanOut, money, OBJECTIVES, parseDollars, PLATFORM_NAME, planProblems, readStep, STEPS, worstCaseCents,
} from '../_lib/plans';
import { requiredSlotsFor, slotGate } from '../_lib/creative-slots';
import { useAds, useLoad } from '../_lib/useAds';
import MasterCreative, { useMasterState } from './MasterCreative';
import { AdsPage, card, Field, field, muted } from './parts';

/** What the later `<CreativeSlotsChecklist>` (components/creatives/**, V5) gets. Pass it as `creativeSlots`; until then a plain box is shown. */
export interface CreativeSlotsContext { planId: string; platform: AdPlanRow['platform']; variantIds: string[]; onChange: (ids: string[]) => void }

const isoStart = (d: string) => (d ? `${d}T00:00:00.000Z` : '');
const isoEnd = (d: string) => (d ? `${d}T23:59:00.000Z` : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateOf = (iso: string) => (iso ? iso.slice(0, 10) : '');

export default function PlanEditor({ detail, reload, creativeSlots }: { detail: PlanDetail; reload: () => void; creativeSlots?: (ctx: CreativeSlotsContext) => ReactNode }) {
  const { ads } = useAds();
  const router = useRouter();
  const accounts = useLoad(() => ads.accounts(), [ads]);
  const [stepQ] = useQueryParam('step');
  const step = readStep(stepQ);
  const [gadd] = useQueryParam('gadd');
  const [gq] = useQueryParam('gq');
  const [masterQ, , masterReady] = useQueryParam('master');
  const [form, setForm] = useState<AdPlanRow>(detail.plan);
  const [busy, setBusy] = useState<'next' | 'back' | 'send' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [moved, setMoved] = useState(0);
  const top = useRef<HTMLElement>(null);
  useReveal(top, moved, { focus: true, block: 'start' });
  useEffect(() => setForm(detail.plan), [detail.plan.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A shared link carries the chosen master (?master=), so it wins over what was saved until the next save.
  useEffect(() => {
    if (masterReady && masterQ && UUID.test(masterQ)) setForm((f) => (f.master_creative_id === masterQ.toLowerCase() ? f : { ...f, master_creative_id: masterQ.toLowerCase() }));
  }, [masterReady, masterQ, detail.plan.id]);

  const set = (p: Partial<AdPlanRow>) => setForm((f) => ({ ...f, ...p }));
  const ui: GeoUi = { add: GEO_KINDS.includes(gadd as GeoKind) ? (gadd as GeoKind) : null, q: gq ?? '' };
  const onUi = (u: GeoUi) => setParams({ gadd: u.add, gq: u.add ? u.q || null : null }, u.add && ui.add === u.add ? 'replace' : 'push');
  const problems = planProblems(form);
  const fan = localFanOut(form);
  const worst = worstCaseCents(form, fan);
  const account = accounts.data?.find((a) => a.id === form.account_id);
  const required = requiredSlotsFor(form);
  const master = useMasterState(form.master_creative_id);
  const gate = slotGate(required, master.state, PLATFORM_NAME[form.platform]);
  const pickMaster = (id: string | null) => { set({ master_creative_id: id }); setParams({ master: id }, 'replace'); };
  // The ad sizes that passed are the plan's creative: the same ids the executor uploads.
  const passed = gate.variantIds.join(',');
  useEffect(() => {
    if (gate.ok) setForm((f) => (f.creative.asset_variant_ids.join(',') === passed ? f : { ...f, creative: { ...f.creative, asset_variant_ids: passed.split(',') } }));
  }, [gate.ok, passed]);

  const save = async () => {
    const saved = await ads.savePlan(form.id, {
      name: form.name, account_id: form.account_id, master_creative_id: form.master_creative_id, objective_type: form.objective_type, geo: form.geo, special_ad_categories: form.special_ad_categories,
      special_ad_answered: form.special_ad_answered, schedule: form.schedule, budget: form.budget, max_total_cents: form.max_total_cents, creative: form.creative,
    });
    setForm(saved);
    reload();
  };
  async function go(to: number, kind: 'next' | 'back') {
    setBusy(kind); setErr(null);
    try { await save(); setParams({ step: String(to), gadd: null, gq: null }, 'push'); setMoved((n) => n + 1); }
    catch (e) { setErr(msg(e, 'Your changes could not be saved. Try again.')); }
    finally { setBusy(null); }
  }
  async function send() {
    setBusy('send'); setErr(null);
    try { await save(); router.push(`/ads/plan/?id=${encodeURIComponent(form.id)}`); }
    catch (e) { setErr(msg(e, 'Your changes could not be saved. Try again.')); setBusy(null); }
  }

  const err1 = (f: string) => problems.find((p) => p.field === f)?.message;
  return (
    <AdsPage title={form.name || 'New ad plan'} id={form.id} idLabel="Plan ID" linkParams={{ id: form.id, step: String(step), master: form.master_creative_id }}>
      <section ref={top} tabIndex={-1} aria-label={`Step ${step} of 4`} className={`grid gap-4 ${REVEAL_MARGIN}`}>
        <ol className="flex flex-wrap gap-2 text-sm" aria-label="Steps">
          {STEPS.map((s) => (
            <li key={s.n} aria-current={s.n === step ? 'step' : undefined} className={`inline-flex min-h-11 items-center rounded-full border px-4 ${s.n === step ? 'border-brand font-semibold' : 'border-neutral-300 dark:border-neutral-700'} ${s.n === step ? '' : muted}`}>{s.n}. {s.title}</li>
          ))}
        </ol>
        {err && <Alert>{err}</Alert>}

        {step === 1 && (
          <div className={card}>
            <h2 className="text-base font-semibold">What is the ad for?</h2>
            <Field label="Plan name" error={form.name ? undefined : err1('name')}><input className={field} value={form.name} onChange={(e) => set({ name: e.target.value })} autoComplete="off" /></Field>
            <Field label="Ad account" hint={account ? `${PLATFORM_NAME[account.platform]}. ${account.env === 'sandbox' ? 'Test account: no real money.' : 'REAL account.'}${account.status === 'needs_auth' ? ' It needs sign-in again (Ads settings).' : ''}` : undefined}>
              <select className={field} value={form.account_id} onChange={(e) => set({ account_id: e.target.value })}>
                {(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.display_name} ({a.env})</option>)}
              </select>
            </Field>
            <Field label="Goal"><select className={field} value={form.objective_type} onChange={(e) => set({ objective_type: e.target.value })}>
              {OBJECTIVES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select></Field>
            <fieldset className="grid gap-2" aria-describedby="special-help">
              <legend className="text-sm font-medium">Special ad categories (required)</legend>
              <p id="special-help" className={`text-xs ${muted}`}>Housing, credit, employment and political ads have extra platform rules. Choose &quot;None&quot; if none apply. You must answer.</p>
              <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" checked={form.special_ad_answered && form.special_ad_categories.length === 0}
                onChange={() => set({ special_ad_answered: true, special_ad_categories: [] })} />None of these apply</label>
              {SPECIAL_CATEGORIES.map((c) => (
                <label key={c} className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" checked={form.special_ad_categories.includes(c)}
                  onChange={(e) => { const next: SpecialCategory[] = e.target.checked ? [...form.special_ad_categories, c] : form.special_ad_categories.filter((x) => x !== c); set({ special_ad_categories: next, special_ad_answered: true }); }} />{CATEGORY_LABEL[c]}</label>
              ))}
              {!form.special_ad_answered && err1('special') && <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">{err1('special')}</p>}
            </fieldset>
            <h3 className="text-sm font-semibold">Pictures and video</h3>
            {creativeSlots ? creativeSlots({ planId: form.id, platform: form.platform, variantIds: form.creative.asset_variant_ids, onChange: (ids) => set({ creative: { ...form.creative, asset_variant_ids: ids } }) }) : (
              <MasterCreative masterId={form.master_creative_id} onPick={pickMaster} required={required} state={master.state} retry={master.retry} platformName={PLATFORM_NAME[form.platform]} />
            )}
            <Field label="Words on the ad"><textarea className={`${field} min-h-24 py-2`} value={form.creative.caption} onChange={(e) => set({ creative: { ...form.creative, caption: e.target.value } })} /></Field>
            <Field label="Link people land on" hint="Must start with https://" error={form.creative.landing_url && !/^https:\/\//.test(form.creative.landing_url) ? err1('landing') : undefined}>
              <input className={field} type="url" inputMode="url" value={form.creative.landing_url} onChange={(e) => set({ creative: { ...form.creative, landing_url: e.target.value } })} autoComplete="off" />
            </Field>
          </div>
        )}

        {step === 2 && (
          <GeoPicker value={form.geo} onChange={(geo: GeoTargeting) => set({ geo })} ui={ui} onUiChange={onUi} resolver={fixtureResolver()} support={fixtureSupport} />
        )}

        {step === 3 && (
          <div className={card}>
            <h2 className="text-base font-semibold">When and how much</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Starts"><input className={field} type="date" value={dateOf(form.schedule.start_at)} onChange={(e) => set({ schedule: { ...form.schedule, start_at: isoStart(e.target.value) } })} /></Field>
              <Field label="Ends" error={err1('schedule')}><input className={field} type="date" value={dateOf(form.schedule.end_at)} onChange={(e) => set({ schedule: { ...form.schedule, end_at: isoEnd(e.target.value) } })} /></Field>
            </div>
            <fieldset className="grid gap-1"><legend className="text-sm font-medium">Budget type</legend>
              {(['lifetime', 'daily'] as const).map((k) => (
                <label key={k} className="flex min-h-11 items-center gap-3"><input type="radio" name="kind" className="size-5" checked={form.budget.kind === k} onChange={() => set({ budget: { ...form.budget, kind: k } })} />{k === 'lifetime' ? 'One amount for the whole run' : 'An amount each day'}</label>
              ))}
            </fieldset>
            <Money label={form.budget.kind === 'daily' ? 'Budget per day ($)' : 'Budget for the run ($)'} cents={form.budget.amount_cents} onCents={(c) => set({ budget: { ...form.budget, amount_cents: c } })} error={err1('budget')} />
            <Money label="Most this plan may spend in total ($)" hint="A hard ceiling. There is no default." cents={form.max_total_cents} onCents={(c) => set({ max_total_cents: c })} error={err1('max')} />
            <div role="status" className={`rounded-md border-2 p-3 text-sm ${worst > form.max_total_cents ? 'border-red-700' : 'border-neutral-300 dark:border-neutral-700'}`}>
              <p className="font-semibold">Worst case: {money(worst)}</p>
              <p className={muted}>{form.budget.kind === 'daily' ? 'A daily budget can overspend on a day (we count up to 2x). ' : ''}{fan > 1 ? `Meta makes ${fan} ad sets (one per radius), each with this budget. ` : ''}This is an estimate; the platform check gives the real number.</p>
              {worst > form.max_total_cents && form.max_total_cents > 0 && <p className="font-semibold text-red-700 dark:text-red-300">✕ More than the total limit {money(form.max_total_cents)}.</p>}
            </div>
          </div>
        )}

        {step === 4 && (
          <div className={card}>
            <h2 className="text-base font-semibold">Check it</h2>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className={muted}>Name</dt><dd className="font-medium">{form.name || '—'}</dd></div>
              <div><dt className={muted}>Account</dt><dd className="font-medium">{account ? `${account.display_name} (${account.env})` : '—'}</dd></div>
              <div><dt className={muted}>Where</dt><dd className="font-medium">{geoSummary(form.geo)}</dd></div>
              <div><dt className={muted}>Master creative</dt><dd className="font-medium [overflow-wrap:anywhere]">{form.master_creative_id ? (master.state.status === 'ready' ? master.state.master.name : form.master_creative_id) : 'None chosen'}</dd></div>
              <div><dt className={muted}>Ad sizes</dt><dd className="font-medium">{gate.ok ? `✓ All ${required.length} ready` : '✕ Not ready'}</dd></div>
              <div><dt className={muted}>Special categories</dt><dd className="font-medium">{!form.special_ad_answered ? 'Not answered' : form.special_ad_categories.length ? form.special_ad_categories.map((c) => CATEGORY_LABEL[c]).join(', ') : 'None'}</dd></div>
              <div><dt className={muted}>Runs</dt><dd className="font-medium">{dateOf(form.schedule.start_at) || '—'} to {dateOf(form.schedule.end_at) || '—'}</dd></div>
              <div><dt className={muted}>Worst case / limit</dt><dd className="font-medium">{money(worst)} / {money(form.max_total_cents)}</dd></div>
              <div><dt className={muted}>Starts as</dt><dd className="font-medium">PAUSED. It cannot spend.</dd></div>
              <div><dt className={muted}>Who must approve</dt><dd className="font-medium">A different person from you. An admin puts it live.</dd></div>
            </dl>
            {problems.length > 0 ? (
              <div role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
                <p className="font-semibold">Fix before it can be approved:</p>
                <ul className="list-disc pl-5">{problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
              </div>
            ) : <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-200">✓ Ready for approval.</p>}
          </div>
        )}
      </section>

      <div className="sticky bottom-[var(--tabbar-h,0px)] z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950">
        <BusyButton variant="secondary" busy={busy === 'back'} busyLabel="Saving…" disabled={busy !== null || step === 1} onClick={() => go(step - 1, 'back')}>Back</BusyButton>
        {step < 4 ? <BusyButton busy={busy === 'next'} busyLabel="Saving…" disabled={busy !== null} onClick={() => go(step + 1, 'next')}>Next</BusyButton>
          : <BusyButton busy={busy === 'send'} busyLabel="Saving…" disabled={busy !== null || !gate.ok} aria-describedby={gate.ok ? undefined : 'send-why'} onClick={send}>Send for approval</BusyButton>}
        {step === 4 && !gate.ok && <p id="send-why" role="status" className={`min-w-0 flex-1 text-sm ${muted}`}>{gate.reason}</p>}
      </div>
    </AdsPage>
  );
}

function Money({ label, cents, onCents, hint, error }: { label: string; cents: number; onCents: (c: number) => void; hint?: string; error?: string }) {
  const [text, setText] = useState(dollarsText(cents));
  const bad = text.trim() !== '' && parseDollars(text) === null;
  return (
    <Field label={label} hint={hint} error={bad ? 'Enter dollars, like 50 or 12.50.' : error}>
      <input className={field} inputMode="decimal" value={text} onChange={(e) => { setText(e.target.value); const c = parseDollars(e.target.value); onCents(c ?? 0); }} autoComplete="off" />
    </Field>
  );
}
