'use client';

import type { ReactNode } from 'react';
import { useCopied } from '../useCopied';
import { statusView, type StatusView, type Tone, type Variant } from './model';

export const muted = 'text-neutral-600 dark:text-neutral-400';

const TONE: Record<Tone, string> = {
  good: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  warn: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  bad: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
  busy: 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200',
  idle: 'bg-neutral-100 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200',
};

/** Status as an icon and words, never colour alone. */
export function StatusChip({ view, className = '' }: { view: StatusView; className?: string }) {
  return (
    <span className={`inline-flex min-h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold ${TONE[view.tone]} ${className}`}>
      <span aria-hidden="true">{view.tone === 'busy' ? <span className="inline-block size-3 rounded-full border-2 border-current border-t-transparent align-[-1px] motion-safe:animate-spin" /> : view.icon}</span>
      {view.label}
    </span>
  );
}
export const VariantChip = ({ v }: { v: Pick<Variant, 'status' | 'blocked_reason'> | null }) => <StatusChip view={statusView(v)} />;

/**
 * A value with a copy button (44 px tall). Shows `text` as written; copies `copy` (default: the same text).
 * `label` names it for screen readers and sits before the value.
 */
export function CopyChip({ label, text, copy, className = '' }: { label: string; text: string; copy?: string; className?: string }) {
  const [state, doCopy] = useCopied();
  return (
    <span className={`inline-flex max-w-full min-w-0 items-center ${className}`}>
      <button
        type="button"
        onClick={() => void doCopy(copy ?? text)}
        title={copy ?? text}
        aria-label={`Copy ${label} ${copy ?? text}`}
        className="inline-flex min-h-11 max-w-full min-w-0 flex-wrap items-center gap-x-2 rounded-md border border-neutral-300 px-3 py-1 text-left text-sm dark:border-neutral-700"
      >
        <span className={muted}>{label}</span>
        <code className="min-w-0 font-mono [overflow-wrap:anywhere]">{text}</code>
        <span aria-hidden="true" className={`text-xs ${muted}`}>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}</span>
      </button>
      <span role="status" aria-live="polite" className="sr-only">{state === 'copied' ? `${label} copied` : state === 'failed' ? `Could not copy ${label}` : ''}</span>
    </span>
  );
}

/** A filter chip. A real button with aria-pressed, 44 px tall. */
export function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${on ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}
    >
      {children}
    </button>
  );
}

/** The chip row scrolls sideways when it must; the page never does. */
export function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
      {children}
    </div>
  );
}

export const card = 'rounded-lg border border-neutral-300 dark:border-neutral-700';
