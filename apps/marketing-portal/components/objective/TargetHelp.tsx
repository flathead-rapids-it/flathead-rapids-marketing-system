'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import { KPI_REASON, suggestTarget, type Baselines, type Plan } from '../../lib/kpiHelp';
import { valueText } from '../../lib/objectives';

// One fetch per page load, shared by every KPI row. A failure is remembered as null: the suggestions then fall back to starter guesses.
let cache: Promise<Baselines | null> | null = null;

/** Past-post numbers for suggestions. null until loaded, and null when they could not be loaded. */
export function useBaselines(): { baselines: Baselines | null; loaded: boolean } {
  const api = useApi();
  const [state, setState] = useState<{ baselines: Baselines | null; loaded: boolean }>({ baselines: null, loaded: false });
  useEffect(() => {
    let live = true;
    cache ??= api.measureBaselines().catch(() => null);
    void cache.then((b) => { if (!live) return; if (!b) cache = null; setState({ baselines: b, loaded: true }); });
    return () => { live = false; };
  }, [api]);
  return state;
}

const CHIP = 'min-h-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium dark:border-neutral-700';

/**
 * Under a target field: why this KPI fits (when the template says), then low, typical and stretch numbers to tap, and what they are based on.
 * Tapping a number only fills the field. The person can edit it, or clear the field: a target is always optional.
 */
export default function TargetHelp({ metric, period, plan, templateKey, onUse }: {
  metric: string; period: 'objective' | 'week' | 'month'; plan: Plan; templateKey?: string; onUse: (n: number) => void;
}) {
  const { baselines, loaded } = useBaselines();
  const s = useMemo(() => suggestTarget(metric, period, plan, baselines), [metric, period, plan, baselines]);
  const reason = templateKey ? KPI_REASON[templateKey]?.[metric] : undefined;
  return (
    <div className="grid gap-1 text-sm" data-target-help={metric}>
      {reason && <p className="break-words text-neutral-600 dark:text-neutral-400">{reason}</p>}
      {!loaded ? <p role="status" className="text-xs text-neutral-600 dark:text-neutral-400">Looking at past posts…</p> : s.type === 'none' ? (
        <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">{s.reason}</p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Suggested target</span>
            {s.guess && <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Guess</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            {([['Low', s.low], ['Typical', s.typical], ['Stretch', s.stretch]] as const).map(([name, n]) => (
              <button key={name} type="button" onClick={() => onUse(n)} className={CHIP} aria-label={`Use ${name.toLowerCase()} target ${valueText(n)}`}>{name} {valueText(n)}</button>
            ))}
          </div>
          <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">{s.basis}</p>
        </>
      )}
    </div>
  );
}
