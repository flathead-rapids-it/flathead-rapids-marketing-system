'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { KIND_LABEL, KIND_MEANS, lintSummary, mailApi, needsApproval, type Content, type MailApi, type Starter, type Template } from '../../lib/mail-api';

export const layoutHref = (id: string) => `/mail/templates/edit/?id=${encodeURIComponent(id)}`;
export const messageHref = (id: string, layout?: string | null) => `/mail/messages/edit/?id=${encodeURIComponent(id)}${layout ? `&layout=${encodeURIComponent(layout)}` : ''}`;
const link = 'inline-flex min-h-11 items-center font-medium underline underline-offset-2';

export function LayoutRows({ rows }: { rows: Template[] }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>No layouts yet. Add one below.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((t) => (
        <li key={t.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={layoutHref(t.id)} className={`${link} text-lg`}>{t.name}</a>
            <IdChip id={t.id} label="Layout ID" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="plain">{KIND_LABEL[t.kind]}</Badge>
            <Badge tone="plain">Version {t.current_version}</Badge>
            {needsApproval(t) && <Badge tone="warn">Waiting for an admin</Badge>}
            {t.archived && <Badge tone="plain">Archived</Badge>}
            <span className={`text-sm ${muted}`}>{lintSummary(t.lint)} · changed {when(t.updated_at)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function MessageRows({ rows, layout }: { rows: Content[]; layout?: string | null }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>No messages yet. Add one below.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="grid min-w-0 gap-1">
            <a href={messageHref(c.id, layout)} className={`${link} text-lg`}>{c.name}</a>
            <span className={`text-sm ${muted}`}>{c.current_version ? `Version ${c.current_version}` : 'Nothing saved yet'} · changed {when(c.updated_at)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">{c.archived && <Badge tone="plain">Archived</Badge>}<IdChip id={c.id} label="Message ID" /></div>
        </li>
      ))}
    </ul>
  );
}

function NewLayout({ api, starters, onDone }: { api: MailApi; starters: Starter[]; onDone: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const chosen = starters.find((s) => s.key === (key || starters[0]?.key));
  async function add() {
    if (!chosen) return;
    setBusy(true); setErr(null);
    try { await api.createTemplate({ name: name.trim(), starter_key: chosen.key }); pushToast({ text: 'Layout added.' }); setName(''); onDone(); }
    catch (e) { setErr(msg(e, 'Could not add the layout.')); } finally { setBusy(false); }
  }
  return (
    <form className={card} aria-label="Add a layout" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add(); }}>
      <h2 className="text-lg font-semibold">Add a layout</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Name"><input className={field} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        <Labeled label="Start from"><select className={field} value={chosen?.key ?? ''} onChange={(e) => setKey(e.target.value)}>{starters.map((s) => <option key={s.key} value={s.key}>{s.name} ({KIND_LABEL[s.kind]})</option>)}</select></Labeled>
      </div>
      {chosen && <p className={`text-sm ${muted}`}>{chosen.description ? `${chosen.description} ` : ''}{KIND_MEANS[chosen.kind]}</p>}
      <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={!name.trim() || !chosen} className="justify-self-start">Add layout</BusyButton>
      {err && <Alert>{err}</Alert>}
    </form>
  );
}

function NewMessage({ api, layouts, preset }: { api: MailApi; layouts: Template[]; preset: string | null }) {
  const usable = layouts.filter((t) => !t.archived && !needsApproval(t));
  const [name, setName] = useState('');
  const [layout, setLayout] = useState(preset ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const chosen = usable.find((t) => t.id === (layout || usable[0]?.id));
  async function add() {
    if (!chosen) return;
    setBusy(true); setErr(null);
    try { const made = await api.createContent(name.trim()); window.location.assign(messageHref(made.data.id, chosen.id)); }
    catch (e) { setErr(msg(e, 'Could not add the message.')); setBusy(false); }
  }
  return (
    <form className={card} aria-label="Add a message" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add(); }}>
      <h2 className="text-lg font-semibold">Write a new message</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Name (only staff see it)"><input className={field} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        <Labeled label="Layout"><select className={field} value={chosen?.id ?? ''} onChange={(e) => setLayout(e.target.value)}>{usable.map((t) => <option key={t.id} value={t.id}>{t.name} ({KIND_LABEL[t.kind]})</option>)}</select></Labeled>
      </div>
      {!usable.length && <p className={`text-sm ${muted}`}>There is no layout to use yet. A service message layout must be approved by an admin first.</p>}
      <BusyButton type="submit" busy={busy} busyLabel="Opening…" disabled={!name.trim() || !chosen} className="justify-self-start">Start writing</BusyButton>
      {err && <Alert>{err}</Alert>}
    </form>
  );
}

/** Layouts (the look) and messages (the words). The open tab and the archived switch live in the address. */
export default function TemplatesPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [viewParam, setView] = useQueryParam('view');
  const view = viewParam === 'messages' ? 'messages' : 'layouts';
  const [arch, setArch] = useQueryParam('archived');
  const archived = arch === '1';
  const [layoutParam] = useQueryParam('layout');
  const layouts = useLoad(() => api.templates({ archived }), [api, archived]);
  const starters = useLoad(() => api.starters(), [api]);
  const messages = useLoad(() => api.contents(archived), [api, archived]);
  const cur = view === 'layouts' ? layouts : messages;
  return (
    <PeoplePage title="Templates and messages" linkParams={{ view: view === 'layouts' ? null : view, archived: archived ? '1' : null, layout: layoutParam }} actions={<a href="/mail/" className={`${secondary} inline-flex items-center`}>Mail home</a>}>
      <p className={muted}>A layout is the look of an email: header, button, footer. A message is the words you put into a layout. Nothing here sends mail.</p>
      <div role="tablist" aria-label="Layouts or messages" className="flex gap-1 border-b border-neutral-300 dark:border-neutral-700">
        {(['layouts', 'messages'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v === 'layouts' ? null : v)}
            className={`min-h-11 px-4 text-sm font-medium ${view === v ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{v === 'layouts' ? 'Layouts' : 'Messages'}</button>
        ))}
      </div>
      <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={archived} onChange={(e) => setArch(e.target.checked ? '1' : null)} /> Show archived</label>
      <LoadState busy={cur.busy} error={cur.error} onRetry={cur.reload} message={view === 'layouts' ? 'Loading layouts' : 'Loading messages'} />
      {!cur.busy && !cur.error && (view === 'layouts' ? <LayoutRows rows={layouts.data?.data ?? []} /> : <MessageRows rows={messages.data?.data ?? []} layout={null} />)}
      {!layouts.error && view === 'layouts' && <NewLayout api={api} starters={starters.data?.data ?? []} onDone={layouts.reload} />}
      {!layouts.error && view === 'messages' && layouts.data && <NewMessage api={api} layouts={layouts.data.data} preset={layoutParam} />}
    </PeoplePage>
  );
}
