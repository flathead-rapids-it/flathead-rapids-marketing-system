'use client';

import { useMemo } from 'react';
import CreativeSlotsChecklist from '../../../components/creatives/CreativeSlotsChecklist';
import { modeMismatch, sourceFor } from '../../../components/creatives/source';
import type { Master } from '../../../components/creatives/model';
import IdChip from '../../../components/IdChip';
import { useApi } from '../../../components/Shell';
import Wait from '../../../components/Wait';
import { masterLabel, type MasterState } from '../_lib/creative-slots';
import { useLoad } from '../_lib/useAds';
import { Field, field, muted } from './parts';

/** The master creative and its ad sizes for the editor. Loads from the Creatives source (fixtures until V1 is live). */
export function useMasterState(masterId: string | null, reloadKey = 0): { state: MasterState; retry: () => void } {
  const api = useApi();
  const source = useMemo(() => sourceFor(api), [api]);
  const mixed = modeMismatch(source);
  const one = useLoad(() => (masterId && !mixed ? source.get(masterId) : Promise.resolve(null)), [source, masterId, reloadKey, mixed]);
  const state: MasterState = !masterId ? { status: 'none' }
    : mixed ? { status: 'error' }
    : one.busy ? { status: 'loading' }
    : one.error || !one.data ? { status: 'error' }
    : { status: 'ready', master: one.data.master, variants: one.data.variants };
  return { state, retry: one.reload };
}

export default function MasterCreative({ masterId, onPick, required, state, retry, platformName }: {
  masterId: string | null; onPick: (id: string | null) => void; required: string[]; state: MasterState; retry: () => void; platformName: string;
}) {
  const api = useApi();
  const source = useMemo(() => sourceFor(api), [api]);
  const masters = useLoad<Master[]>(() => source.list(), [source]);
  const list = masters.data ?? [];
  const known = !masterId || list.some((m) => m.id === masterId);
  const needParam = required.length ? `&need=${encodeURIComponent(required.join(','))}` : '';

  return (
    <div className="grid gap-3" data-slot="master-creative">
      {modeMismatch(source) && <p role="alert" className="rounded-md border border-amber-600 px-3 py-2 text-sm">Sample creatives are showing next to live ad plans. Creatives are not loaded, and Send for approval stays off.</p>}
      <Field label="Master creative" hint="The picture or video every ad size is made from.">
        <select className={field} value={masterId ?? ''} disabled={masters.busy} onChange={(e) => onPick(e.target.value || null)}>
          <option value="">{masters.busy ? 'Loading…' : 'Choose a master creative'}</option>
          {!known && masterId && <option value={masterId}>Unknown creative {masterId.slice(-8).toUpperCase()}</option>}
          {list.map((m) => <option key={m.id} value={m.id}>{masterLabel(m)}</option>)}
        </select>
      </Field>
      <Wait active={masters.busy} error={masters.error ? 'The list of creatives could not be loaded.' : undefined} message="Loading creatives…" onRetry={masters.reload} scroll={false} />
      {masterId && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <IdChip id={masterId} label="Master creative ID" showLabel />
          <a className="inline-flex min-h-11 items-center font-medium underline" href={`/creatives/?id=${encodeURIComponent(masterId)}${needParam}`}>Open this creative</a>
        </div>
      )}
      {state.status === 'loading' && <Wait active message="Checking the ad sizes…" scroll={false} />}
      {state.status === 'error' && <Wait active={false} message="Loading" error="This creative could not be loaded. It may not exist." onRetry={retry} scroll={false} />}
      {state.status === 'ready' && (
        <>
          <p className={`text-sm ${muted}`}>Ad sizes {platformName} needs for this plan:</p>
          <CreativeSlotsChecklist required={required} variants={state.variants} master={state.master} hrefFor={(s) => `/creatives/?id=${encodeURIComponent(state.master.id)}&slot=${encodeURIComponent(s)}`} />
          {required.length === 0 && <p className={`text-sm ${muted}`}>No ad sizes are listed for {platformName} yet.</p>}
        </>
      )}
    </div>
  );
}
