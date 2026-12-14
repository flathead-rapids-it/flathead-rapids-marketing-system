'use client';

// Small pieces the Mail pages share (templates, messages, suppressions, settings, sends). The page frame, load notice,
// not-found screen, badges and field styles come from components/people/parts.

import { useId, useState, type ReactNode } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from '../AuthProvider';
import { BusyButton, secondary } from '../ui';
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

/** A two-step confirm for a risky click. Shows the question, then Yes or Cancel. */
export function Confirm({ text, yes, busy, onYes, children }: { text: string; yes: string; busy?: boolean; onYes: () => void | Promise<void>; children: (open: () => void) => ReactNode }) {
  const [asking, setAsking] = useState(false);
  const id = useId();
  if (!asking) return <>{children(() => setAsking(true))}</>;
  return (
    <div role="alertdialog" aria-labelledby={id} className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
      <p id={id} className="font-semibold">{text}</p>
      <div className="flex flex-wrap gap-2">
        <BusyButton variant="danger" busy={busy} busyLabel="Working…" onClick={async () => { await onYes(); setAsking(false); }}>{yes}</BusyButton>
        <button type="button" onClick={() => setAsking(false)} className={secondary}>Cancel</button>
      </div>
    </div>
  );
}
