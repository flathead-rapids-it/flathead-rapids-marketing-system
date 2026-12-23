'use client';

// Small pieces every People page shares. Rules (owner): no max width, IDs with a copy button, the page state in the address bar
// with a Copy link button, a spinner for any wait, 44 px buttons, and a clear "not found" screen.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { URL_EVENT } from '../../lib/deeplink';
import { usePathname } from 'next/navigation';
import Wait from '../Wait';
import IdChip from '../IdChip';
import CopyLink from '../CopyLink';
import { PAGE_SHELL } from '../PageShell';
import { secondary } from '../ui';
import { DOWN_TEXT, TAB_LABEL, TABS, addressBadge, serviceDown, type Tab } from '../../lib/people-api';
import { errorText } from '../../lib/pageError';
import { areaOf } from '../../lib/mail-routes';
import PeopleTabs from './AreaTabs';
import MailTabs from '../mail/MailTabs';
import StatusBar from '../mail/StatusBar';

export const muted = 'text-neutral-600 dark:text-neutral-400';
export const card = 'grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700';
export const field = 'min-h-11 w-full rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

export type Loaded<T> = { data: T | null; error: unknown; busy: boolean; reload: () => void };

/** Runs `fn` on mount and whenever `deps` change. Only the newest answer counts. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; busy: boolean }>({ data: null, error: null, busy: true });
  const turn = useRef(0);
  const run = useCallback(() => {
    const mine = ++turn.current;
    setState((s) => ({ ...s, busy: true, error: null }));
    fn().then(
      (data) => { if (mine === turn.current) setState({ data, error: null, busy: false }); },
      (error) => { if (mine === turn.current) setState((s) => ({ ...s, error, busy: false })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { data: state.data, error: state.error, busy: state.busy, reload: run };
}

/** The page box plus the title row: title, optional ID chip and the Copy link button for the page state. */
export function PeoplePage({ title, id, idLabel, linkParams, actions, children }: { title: string; id?: string; idLabel?: string; linkParams: Record<string, string | null | undefined>; actions?: ReactNode; children: ReactNode }) {
  const path = usePathname();
  const area = areaOf(path);
  // A table's sort, page and hidden columns (?sort= ?dir= ?page= ?hide=, also with a prefix like ?histsort=) go into Copy link as they are.
  const [tableSearch, setTableSearch] = useState('');
  useEffect(() => {
    const read = () => setTableSearch(window.location.search);
    read();
    window.addEventListener('popstate', read);
    window.addEventListener(URL_EVENT, read);
    return () => { window.removeEventListener('popstate', read); window.removeEventListener(URL_EVENT, read); };
  }, []);
  const tableParams: Record<string, string> = {};
  new URLSearchParams(tableSearch).forEach((v, k) => { if (/^[a-z]*(sort|dir|page|hide)$/.test(k)) tableParams[k] = v; });
  linkParams = { ...tableParams, ...linkParams };
  return (
    <main className={PAGE_SHELL}>
      {area && (
        // The frame: tabs, then (Email only) the sending bar. Sticky, so Stop all sending is always in reach. It sits inside Shell, so it never shows to a signed-out person.
        <div data-mail-frame={area} className="sticky top-0 z-30 -mx-4 -mt-4 grid gap-1 border-b border-neutral-300 bg-white px-4 pb-2 pt-2 dark:border-neutral-700 dark:bg-neutral-950">
          {area === 'mail' ? <MailTabs path={path} /> : <PeopleTabs path={path} />}
          {area === 'mail' && <StatusBar />}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {id && <IdChip id={id} label={idLabel ?? 'ID'} />}
          <CopyLink params={linkParams} />
          {actions}
        </div>
      </div>
      {children}
    </main>
  );
}

/** What a failed or slow load looks like. The service not answering is its own plain message. */
export function LoadState({ busy, error, onRetry, message }: { busy: boolean; error: unknown; onRetry: () => void; message: string }) {
  if (error) {
    if (serviceDown(error)) {
      return (
        <div role="status" className={`${card} bg-neutral-50 dark:bg-neutral-900`}>
          <p className="font-medium">{DOWN_TEXT}</p>
          <button type="button" onClick={onRetry} className={`${secondary} justify-self-start`}>Try again</button>
        </div>
      );
    }
    const text = (error as { message?: string })?.message || errorText(error);
    return <Wait active={false} message={message} error={text} onRetry={onRetry} />;
  }
  return <Wait active={busy} message={message} reserve={false} />;
}

/** The "not found" screen for an id in the address that the API does not know. Keeps the id visible and copyable. */
export function NotFoundPanel({ what, id, backHref, backLabel }: { what: string; id: string; backHref: string; backLabel: string }) {
  return (
    <div role="alert" className={`${card}`}>
      <h2 className="text-lg font-semibold">We could not find this {what}</h2>
      <div><IdChip id={id} label={`${what} ID`} length={Math.max(id.length, 1)} showLabel /></div>
      <a href={backHref} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">{backLabel}</a>
    </div>
  );
}

export function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'plain'; children: ReactNode }) {
  const c = tone === 'ok' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
    : tone === 'warn' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
    : tone === 'bad' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
    : 'bg-neutral-100 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100';
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-medium ${c}`}>{children}</span>;
}

export function StateBadge({ state }: { state: string }) {
  const b = addressBadge(state);
  return <Badge tone={b.tone}>{b.text}</Badge>;
}

export function Labeled({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`grid gap-1 text-sm font-medium ${className}`}>{label}{children}</label>;
}

/** Tabs kept in the address (?tab=). Radio-less links styled as tabs: a button each, 44 px high, scrolls sideways on a phone. */
export function Tabs({ tab, onTab, hide = [] }: { tab: Tab; onTab: (t: Tab) => void; hide?: Tab[] }) {
  return (
    <div role="tablist" aria-label="Sections" className="flex gap-1 overflow-x-auto border-b border-neutral-300 dark:border-neutral-700">
      {TABS.filter((t) => !hide.includes(t)).map((t) => (
        <button
          key={t} type="button" role="tab" aria-selected={tab === t} id={`tab-${t}`} aria-controls="tab-panel" onClick={() => onTab(t)}
          className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${tab === t ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}
        >{TAB_LABEL[t]}</button>
      ))}
    </div>
  );
}

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '');
