'use client';

// Small pieces the Mail pages share (templates, messages, suppressions, settings, sends). The page frame, load notice,
// not-found screen, badges and field styles come from components/people/parts.

import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from '../AuthProvider';
import { danger, primary, secondary } from '../ui';
import { useReveal } from '../useReveal';
import { card, muted } from '../people/parts';
import { PREVIEW_WIDTH, lintSummary, type Issue, type Lint, type PreviewSize } from '../../lib/mail-api';

/** True for an admin. The API checks again: this only decides what to show. */
export function useIsAdmin(): boolean {
  const { account } = useAuth();
  return rolesOf(account).includes('admin');
}

/** The rendered mail in a sandboxed frame (no scripts, no links followed). Phone and desktop widths. */
export function PreviewFrame({ html, size, title = 'Preview of the email' }: { html: string; size: PreviewSize; title?: string }) {
  return (
    <div className="flex justify-center overflow-x-auto rounded-lg border border-neutral-300 bg-neutral-100 p-2 dark:border-neutral-700 dark:bg-neutral-800">
      <iframe title={title} sandbox="" srcDoc={html} style={{ width: '100%', maxWidth: PREVIEW_WIDTH[size] }} className="block h-[34rem] border-0 bg-white" />
    </div>
  );
}

/** Phone / Desktop choice, kept in the page address by the caller. */
export function SizeToggle({ size, onSize }: { size: PreviewSize; onSize: (s: PreviewSize) => void }) {
  return (
    <div role="group" aria-label="Preview size" className="flex gap-2">
      {(['phone', 'desktop'] as const).map((s) => (
        <button key={s} type="button" aria-pressed={size === s} onClick={() => onSize(s)}
          className={`min-h-11 rounded-lg border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${size === s ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>
          {s === 'phone' ? 'Phone' : 'Desktop'}
        </button>
      ))}
    </div>
  );
}

function IssueList({ items, tone }: { items: Issue[]; tone: 'bad' | 'warn' }) {
  if (!items.length) return null;
  const c = tone === 'bad' ? 'text-red-800 dark:text-red-200' : 'text-amber-800 dark:text-amber-200';
  return <ul className={`grid gap-1 text-sm ${c}`}>{items.map((i, n) => <li key={`${i.code}-${n}`}><span className="font-medium">{tone === 'bad' ? 'Fix: ' : 'Tip: '}</span>{i.message}</li>)}</ul>;
}

/** The lint result in plain words. Problems block a send; tips do not. */
export function LintPanel({ lint }: { lint: Lint | null | undefined }) {
  return (
    <section aria-label="Checks" className={card}>
      <h3 className="font-semibold">Checks: {lintSummary(lint)}</h3>
      {lint && <IssueList items={lint.errors} tone="bad" />}
      {lint && <IssueList items={lint.warnings} tone="warn" />}
      {lint && lint.ok && !lint.warnings.length && <p className={`text-sm ${muted}`}>Nothing to fix.</p>}
      {lint && !lint.ok && <p className={`text-sm ${muted}`}>A message with problems can be saved, but it cannot be sent.</p>}
    </section>
  );
}

/** True once `active` has been true for `ms` milliseconds. Resets when it turns false. */
export function useAfter(active: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) { setLate(false); return; }
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return active && late;
}

export const SPINNER_AFTER_MS = 300;
export const STILL_WORKING_AFTER_MS = 3000;
const VARIANT = { primary, secondary, danger } as const;

/**
 * The one wait button for every Email slow click. Busy: disabled and aria-busy at once, a spinner after 300 ms (a fast
 * click does not flash), and an aria-live "Still working..." line after 3 s. The label keeps its width.
 */
export function BusyButton({ busy = false, busyLabel, variant = 'primary', type = 'button', disabled, className = '', wrapperClassName = '', children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { busy?: boolean; busyLabel?: string; variant?: keyof typeof VARIANT; wrapperClassName?: string; children?: ReactNode }) {
  const spin = useAfter(busy, SPINNER_AFTER_MS);
  const slow = useAfter(busy, STILL_WORKING_AFTER_MS);
  // `className` styles the button. `wrapperClassName` sizes and places the wrapper (w-full, ml-auto, flex-1); with w-full the button fills it.
  const fill = /(^|\s)w-full(\s|$)/.test(wrapperClassName) ? 'w-full' : '';
  return (
    <span className={`inline-grid justify-items-start gap-1 ${fill ? 'justify-items-stretch' : ''} ${wrapperClassName}`}>
      <button {...rest} type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={`${VARIANT[variant]} relative inline-grid items-center justify-items-center ${fill} ${className}`}>
        <span className={`col-start-1 row-start-1 ${spin ? 'invisible' : ''}`}>{children}</span>
        {spin && (
          <span className="col-start-1 row-start-1 flex items-center gap-2">
            <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent opacity-80 motion-safe:animate-spin" />
            {busyLabel}
          </span>
        )}
      </button>
      <span role="status" aria-live="polite" className={slow ? `text-sm ${muted}` : 'sr-only'}>{slow ? 'Still working…' : ''}</span>
    </span>
  );
}

/** Buttons in fixed places on every modal and confirm: Back on the left, the main action on the right, on a phone too. */
export function ButtonRow({ back, main }: { back: ReactNode; main: ReactNode }) {
  return <div className="flex items-start justify-between gap-2">{back}{main}</div>;
}

/** A two-step confirm for a risky click. Shows the question (scrolled into view), then Back on the left and the action on the right. */
export function Confirm({ text, yes, busy, onYes, sheet = false, children }: { text: string; yes: string; busy?: boolean; onYes: () => void | Promise<void>; sheet?: boolean; children: (open: () => void) => ReactNode }) {
  const [asking, setAsking] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useReveal(box, asking);
  if (!asking) return <>{children(() => setAsking(true))}</>;
  // Contract: if onYes throws, the question stays open and the caller shows the error (nothing is rethrown here).
  // sheet: a fixed panel at the bottom of the screen (max 80% of its height), so a sticky parent does not grow. The trigger stays in place.
  const look = sheet
    ? 'fixed inset-x-0 bottom-0 z-50 max-h-[80dvh] overflow-y-auto rounded-t-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl md:inset-x-auto md:bottom-4 md:right-4 md:w-96 md:rounded-xl'
    : 'rounded-md p-3';
  return (
    <>
      {sheet && children(() => setAsking(true))}
      <div ref={box} role="alertdialog" aria-labelledby={id} className={`grid gap-3 bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100 ${look}`}>
        <p id={id} className="font-semibold">{text}</p>
        <ButtonRow
          back={<button type="button" onClick={() => setAsking(false)} className={secondary}>Back</button>}
          main={<BusyButton variant="danger" busy={busy} busyLabel="Working…" onClick={async () => { try { await onYes(); setAsking(false); } catch { /* the caller shows the error */ } }}>{yes}</BusyButton>}
        />
      </div>
    </>
  );
}
