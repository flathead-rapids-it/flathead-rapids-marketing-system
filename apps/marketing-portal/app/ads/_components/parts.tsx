'use client';

// Small pieces every Ads page shares. Owner rules: no max width, IDs with a copy button, page state in the address bar with a Copy link
// button, a spinner for any wait, 44 px targets, a clear not-found screen, staff only (Shell), who approved and who went live shown.
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { BottomSheet } from '../../../components/BottomSheet';
import CopyLink from '../../../components/CopyLink';
import IdChip from '../../../components/IdChip';
import PageShell from '../../../components/PageShell';
import Wait from '../../../components/Wait';
import { Alert, BusyButton, msg } from '../../../components/ui';
import { errorText } from '../../../lib/pageError';
import type { AdFlags, PlanStatus } from '../../../lib/ads-api';
import { STATUS_CLS, STATUS_LABEL } from '../_lib/plans';
import { useAds, useLoad } from '../_lib/useAds';

export const muted = 'text-neutral-600 dark:text-neutral-400';
export const card = 'grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700';
export const field = 'min-h-11 w-full rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

export function StatusChip({ status }: { status: PlanStatus }) {
  return <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-xs font-semibold ${STATUS_CLS[status]}`}>{STATUS_LABEL[status]}</span>;
}

/** A labelled input row. The label is text, not a placeholder. */
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className={`text-xs ${muted}`}>{hint}</span>}
      {error && <span role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">{error}</span>}
    </label>
  );
}

/** Used bar. `level` colours it; the numbers are always written next to it too (never colour alone). */
export function Bar({ pct, level }: { pct: number; level: 'ok' | 'warn' | 'full' }) {
  const cls = level === 'full' ? 'bg-red-700' : level === 'warn' ? 'bg-amber-600' : 'bg-green-700';
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-2 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
      <div className={`h-full ${cls}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** The "Ads: ON / OFF" pill. Always visible in the Ads header. Tap opens a confirm sheet (admins act, others read). */
export function AdsPill({ flags, onChange, admin }: { flags: AdFlags | null; onChange: () => void; admin: boolean }) {
  const { ads } = useAds();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const on = !!flags?.ads_enabled;
  async function run() {
    setBusy(true); setErr(null);
    try {
      if (on) {
        const k = await ads.kill();
        setDone(`Ads are OFF. ${k.paused} live plan${k.paused === 1 ? '' : 's'} paused.${k.failed.length ? ` ${k.failed.length} account${k.failed.length === 1 ? '' : 's'} could not be paused: ${k.failed.map((f) => f.reason).join(' ')}` : ''}`);
      } else {
        await ads.setAdsEnabled(true);
        setDone('Ads are ON. Nothing goes live by itself.');
      }
      onChange();
    } catch (e) { setErr(msg(e, 'That did not work. Nothing was changed that we know of. Check the plans, then try again.')); }
    finally { setBusy(false); }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); setDone(null); setErr(null); }}
        disabled={!flags}
        aria-label={`Ads switch: ${on ? 'ON' : 'OFF'}. Open`}
        className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-bold ${on ? 'bg-red-700 text-white' : 'border-2 border-neutral-500 text-neutral-900 dark:text-neutral-100'}`}
      >
        <span aria-hidden>{on ? '●' : '○'}</span>Ads: {flags ? (on ? 'ON' : 'OFF') : '…'}
      </button>
      {open && (
        <BottomSheet label={on ? 'Turn ads off' : 'Turn ads on'} onClose={() => setOpen(false)}>
          <h2 className="text-lg font-semibold">{on ? 'Turn ads OFF?' : 'Turn ads ON?'}</h2>
          {done ? <p role="status">{done}</p> : on ? (
            <p>This pauses every live ad now, at every platform, and stops new ones. It is the kill switch. Plans keep their place and can be started again later by a different person.</p>
          ) : (
            <p>Ads will be allowed to run. Nothing goes live by itself: each plan still needs a different person to approve it and an admin to put it live.</p>
          )}
          {err && <Alert>{err}</Alert>}
          {!admin && !done && <p className={muted}>Only an admin can change this switch.</p>}
          <div className="flex flex-wrap gap-2">
            {!done && <BusyButton variant={on ? 'danger' : 'primary'} busy={busy} busyLabel={on ? 'Pausing everything…' : 'Turning on…'} disabled={!admin || !flags} onClick={run}>{on ? 'Turn off and pause everything' : 'Turn ads on'}</BusyButton>}
            <BusyButton variant="secondary" onClick={() => setOpen(false)}>{done ? 'Close' : 'Cancel'}</BusyButton>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

/** Page box + the Ads header (title, switch, links) + the copy link and ID row. */
export function AdsPage({ title, id, idLabel, linkParams, children, actions }: { title: string; id?: string; idLabel?: string; linkParams: Record<string, string | null | undefined>; children: ReactNode; actions?: ReactNode }) {
  const { ads, me, fixtures } = useAds();
  const flags = useLoad(() => ads.flags(), [ads]);
  return (
    <PageShell>
      <header className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 flex-1 text-xl font-semibold">{title}</h1>
          <AdsPill flags={flags.data} onChange={flags.reload} admin={me.roles.includes('admin')} />
        </div>
        <nav aria-label="Ads" className="flex flex-wrap gap-x-4 text-sm">
          <Link href="/ads/" className="inline-flex min-h-11 items-center font-medium underline">Plans</Link>
          <Link href="/ads/spend/" className="inline-flex min-h-11 items-center font-medium underline">Spend and caps</Link>
          <Link href="/ads/settings/" className="inline-flex min-h-11 items-center font-medium underline">Ads settings</Link>
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          {id && <IdChip id={id} label={idLabel ?? 'ID'} showLabel />}
          <CopyLink params={linkParams} />
          {actions}
        </div>
        {fixtures && <p role="note" className="rounded-md border border-amber-600 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">Sample data. The ads service is not connected yet, so nothing here is real and nothing is sent to any ad platform.</p>}
      </header>
      {children}
    </PageShell>
  );
}

/** Loading, error and empty states in one place. */
export function Loading({ what }: { what: string }) { return <Wait active message={`Loading ${what}`} />; }
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) { return <Wait active={false} message="" error={errorText(error)} onRetry={onRetry} />; }
