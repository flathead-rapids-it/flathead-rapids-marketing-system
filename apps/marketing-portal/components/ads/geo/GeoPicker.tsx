'use client';

import { useCallback, useRef, useState } from 'react';
import IdChip from '../../IdChip';
import AddPlaceSheet, { Spinner } from './AddPlaceSheet';
import { addRule, describeRule, KIND_LABEL, localProblems, platformBadges, PRESENCE_LABEL, removeRule, setPresence, toggleMode, worstCase } from './geoState';
import type { AudiencePresence, Fidelity, GeoKind, GeoMode, GeoResolver, GeoRule, GeoTargeting, GeoUi, PlatformSupport, RuleBody, SupportProvider } from './types';
import { primary, secondary } from '../../ui';
const btn = `${secondary} inline-flex items-center justify-center text-sm`;
const cta = `${primary} inline-flex items-center justify-center`;

const muted = 'text-neutral-600 dark:text-neutral-400';

const BADGE: Record<Fidelity, { icon: string; text: string; cls: string }> = {
  exact: { icon: '✓', text: 'Exact', cls: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' },
  approximated: { icon: '≈', text: 'Approximated', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
  unsupported: { icon: '✕', text: 'Cannot', cls: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200' },
};
const LEVEL_CLS = {
  empty: 'border-neutral-300 dark:border-neutral-700',
  ok: 'border-green-700',
  warn: 'border-amber-600',
  blocked: 'border-red-700',
} as const;

export function Badge({ f }: { f: Fidelity }) {
  const b = BADGE[f];
  return <span className={`inline-flex min-h-6 items-center gap-1 rounded-full px-2 text-xs font-semibold ${b.cls}`}><span aria-hidden="true">{b.icon}</span>{b.text}</span>;
}

/**
 * Where should the ad show? A LIST of places (no map), include and exclude, with a check per platform.
 *
 * Controlled. Nothing here talks to the network:
 *  - `value` / `onChange`: the neutral geo document (same shape as ads-core GeoTargeting).
 *  - `ui` / `onUiChange`: the open Add sheet and its search text. Keep both in the URL with geoParams() / readGeoParams().
 *  - `resolver`: place search (injected; fixtures until the ads service has one).
 *  - `support`: per-platform check (injected; fixtures until the ads service has one).
 *  - `unreadable`: the link's ?geo= could not be read; shows a not-found style notice.
 *  - `checking`: true while the host is waiting for the real support check; shows a spinner.
 */
export default function GeoPicker({
  value, onChange, ui, onUiChange, resolver, support, unreadable = false, checking = false, disabled = false, newId,
}: {
  value: GeoTargeting;
  onChange: (next: GeoTargeting) => void;
  ui: GeoUi;
  onUiChange: (next: GeoUi) => void;
  resolver: GeoResolver;
  support: SupportProvider;
  unreadable?: boolean;
  checking?: boolean;
  disabled?: boolean;
  newId?: () => string;
}) {
  const [notice, setNotice] = useState('');
  const addBtn = useRef<HTMLButtonElement>(null);
  const makeId = newId ?? (() => crypto.randomUUID());
  const sup: PlatformSupport[] = support(value);
  const badges = platformBadges(sup);
  const wc = worstCase(value, sup);
  const problems = localProblems(value);
  const byRule = new Map<string, Fidelity[]>();
  for (const p of sup) for (const r of p.rules) byRule.set(r.rule_id, [...(byRule.get(r.rule_id) ?? []), r.fidelity]);

  const edit = useCallback((r: { geo: GeoTargeting; error?: string }) => {
    if (r.error) { setNotice(r.error); return r.error; }
    onChange(r.geo);
    return undefined;
  }, [onChange]);

  const onAdd = (body: RuleBody, mode: GeoMode): string | undefined => {
    const err = edit(addRule(value, body, mode, makeId()));
    if (!err) {
      setNotice(`Added ${body.label}.`);
      onUiChange({ add: null, q: '' });
      setTimeout(() => addBtn.current?.focus(), 0);
    }
    return err;
  };

  const kind: GeoKind = ui.add ?? 'city';

  return (
    <section aria-labelledby="geo-h" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="geo-h" className="text-lg font-semibold">Where should it show?</h2>
        <button ref={addBtn} type="button" disabled={disabled} onClick={() => onUiChange({ add: ui.add ?? 'city', q: '' })} className={cta}>
          Add place
        </button>
      </div>

      {unreadable && (
        <p role="alert" className="rounded-lg border border-amber-600 p-3 text-sm">
          The places in this link could not be read, so the list starts empty. Add them again, or ask for a fresh link.
        </p>
      )}

      <p role="status" className="sr-only">{notice}</p>
      {notice && !notice.startsWith('Added') && <p role="alert" className="text-sm text-red-800 dark:text-red-300">{notice}</p>}

      {value.rules.length === 0 ? (
        <div className="rounded-lg border border-dashed border-neutral-400 p-4 text-sm dark:border-neutral-600">
          <p className="font-medium">No places yet.</p>
          <p className={muted}>Add a state, city, ZIP list or a circle around a place. At least one must be “Include”.</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Places">
          {value.rules.map((r: GeoRule) => {
            const inc = r.mode === 'include';
            const fids = byRule.get(r.id) ?? [];
            const worst: Fidelity | null = fids.includes('unsupported') ? 'unsupported' : fids.includes('approximated') ? 'approximated' : fids.length ? 'exact' : null;
            return (
              <li key={r.id} className={`flex min-w-0 flex-col gap-2 rounded-lg border-2 p-3 ${inc ? 'border-green-700' : 'border-red-700'}`}>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className={`inline-flex min-h-6 items-center gap-1 rounded-full px-2 text-xs font-semibold ${inc ? BADGE.exact.cls : BADGE.unsupported.cls}`}>
                    <span aria-hidden="true">{inc ? '✓' : '⊘'}</span>{inc ? 'Include' : 'Not these'}
                  </span>
                  <span className={`text-xs ${muted}`}>{KIND_LABEL[r.kind]}</span>
                  {worst && worst !== 'exact' && <Badge f={worst} />}
                </div>
                <p className="break-words font-medium">{describeRule(r)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <IdChip id={r.id} label="Place ID" />
                  <button type="button" disabled={disabled} onClick={() => edit(toggleMode(value, r.id))} aria-label={`Change ${r.label} to ${inc ? 'Not these' : 'Include'}`} className={btn}>
                    {inc ? 'Make “Not these”' : 'Make “Include”'}
                  </button>
                  <button type="button" disabled={disabled} onClick={() => { onChange(removeRule(value, r.id)); setNotice(`Removed ${r.label}.`); }} aria-label={`Remove ${r.label}`} className={btn}>
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {problems.length > 0 && value.rules.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-red-800 dark:text-red-300">
          {problems.map((p) => <li key={p.code + (p.rule_id ?? '')}>{p.message}</li>)}
        </ul>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Who sees it</legend>
        {(Object.keys(PRESENCE_LABEL) as AudiencePresence[]).map((p) => (
          <label key={p} className={`flex min-h-11 items-start gap-3 rounded-lg border p-3 ${value.audience_presence === p ? 'ring-2 ring-brand border-transparent' : 'border-neutral-300 dark:border-neutral-700'}`}>
            <input type="radio" name="geo-presence" checked={value.audience_presence === p} disabled={disabled} onChange={() => onChange(setPresence(value, p))} className="mt-1 size-5" />
            <span className="min-w-0">
              <span className="block break-words font-medium">{PRESENCE_LABEL[p].title}</span>
              <span className={`block break-words text-sm ${muted}`}>{PRESENCE_LABEL[p].help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div role="group" className="flex flex-col gap-2" aria-labelledby="geo-platforms">
        <h3 id="geo-platforms" className="text-sm font-semibold">Platform check</h3>
        {checking && <Spinner label="Checking the platforms…" />}
        {value.rules.length === 0 ? (
          <p className={`text-sm ${muted}`}>Add a place to see what each platform can do.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {badges.map((b) => (
              <li key={b.platform} className="flex min-w-0 flex-col gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{b.name}</span><Badge f={b.fidelity} /></div>
                {b.reasons.map((t) => <p key={t} className={`break-words text-sm ${muted}`}>{t}</p>)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={`rounded-lg border-2 p-3 ${LEVEL_CLS[wc.level]}`}>
        <h3 className="text-sm font-semibold">Worst case</h3>
        <ul className="mt-1 flex flex-col gap-1 text-sm">
          {wc.lines.map((l) => <li key={l} className="break-words">{l}</li>)}
        </ul>
      </div>

      {ui.add && (
        <AddPlaceSheet
          kind={kind}
          q={ui.q}
          onKind={(k) => onUiChange({ add: k, q: '' })}
          onQ={(q) => onUiChange({ add: kind, q })}
          onClose={() => { onUiChange({ add: null, q: '' }); setTimeout(() => addBtn.current?.focus(), 0); }}
          onAdd={onAdd}
          resolver={resolver}
        />
      )}
    </section>
  );
}
