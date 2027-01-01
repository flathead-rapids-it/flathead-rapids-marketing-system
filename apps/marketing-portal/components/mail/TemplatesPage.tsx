'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { setParams } from '../../lib/deeplink';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Alert, msg, primary, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { BusyButton, ButtonRow, useIsAdmin } from './parts';
import { KindPicker } from './KindPicker';
import { KIND_LABEL, KIND_MEANS, lintSummary, mailApi, needsApproval, type Content, type Kind, type MailApi, type Starter, type Template } from '../../lib/mail-api';
import { LIBRARY_PAGE, limiter, matchName, oldView, pageOf, parseStart, startValue, templateUseHref, type StartFrom } from '../../lib/mail-api-templates';
import { TEMPLATES, TEMPLATE_LAYOUTS, layoutHref, messageHref, stubTarget } from '../../lib/mail-routes';

export { layoutHref, messageHref };
const link = 'inline-flex min-h-11 items-center font-medium underline underline-offset-2';
const cell = 'rounded-lg border border-neutral-300 p-3 dark:border-neutral-700';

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

// ---- Thumbnails: one preview call per card, only when the card scrolls into view, 4 at a time, never on a phone ----

const thumbQueue = limiter(4);

function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 768px)');
    const set = () => setWide(m.matches);
    set();
    m.addEventListener('change', set);
    return () => m.removeEventListener('change', set);
  }, []);
  return wide;
}

function Thumb({ api, id, name }: { api: MailApi; id: string; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [state, setState] = useState<'wait' | 'none' | 'failed' | 'done'>('wait');
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setSeen(true); o.disconnect(); } });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    thumbQueue(async () => {
      const c = await api.content(id);
      const v = c.data.version;
      if (!v) return null;
      const p = await api.preview({ template_version_id: v.email_template_version_id, content: { subject: v.subject, preheader: v.preheader, slots: v.body?.slots ?? {} } });
      return p.data.html;
    }).then((h) => { if (!live) return; if (h === null) setState('none'); else { setHtml(h); setState('done'); } }, () => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [api, id, seen]);
  return (
    <div ref={box} className="relative h-48 w-40 shrink-0 overflow-hidden rounded-md border border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800">
      {html && <iframe title={`Preview of ${name}`} sandbox="" srcDoc={html} tabIndex={-1} aria-hidden style={{ width: 600, height: 720, transform: 'scale(0.267)', transformOrigin: 'top left' }} className="pointer-events-none block border-0 bg-white" />}
      {state === 'wait' && <span className="absolute inset-0 grid place-items-center"><span aria-hidden className="size-5 rounded-full border-2 border-neutral-400 border-t-transparent motion-safe:animate-spin" /><span className="sr-only">Drawing the preview</span></span>}
      {state !== 'wait' && state !== 'done' && <span className={`absolute inset-0 grid place-items-center p-2 text-center text-xs ${muted}`}>{state === 'none' ? 'Nothing saved yet' : 'No picture'}</span>}
    </div>
  );
}

// ---- The library ----

export function MessageRows({ rows, api, onChanged }: { rows: Content[]; api?: MailApi; onChanged?: () => void }) {
  const wide = useWide();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!rows.length) return <p className={`${card} ${muted}`}>Nothing here.</p>;
  async function duplicate(c: Content) {
    if (!api) return;
    setBusy(`dup:${c.id}`); setErr(null);
    try {
      const old = await api.content(c.id);
      const made = await api.createContent(`Copy of ${c.name}`.slice(0, 160));
      const v = old.data.version;
      if (v) await api.saveContentVersion(made.data.id, { subject: v.subject, preheader: v.preheader, slots: v.body?.slots ?? {}, images: v.body?.images ?? [], email_template_version_id: v.email_template_version_id });
      pushToast({ text: 'Copy made.' });
      router.push(messageHref(made.data.id));
    } catch (e) { setErr(msg(e, 'Could not make a copy.')); setBusy(null); }
  }
  async function archive(c: Content) {
    if (!api) return;
    setBusy(`arc:${c.id}`); setErr(null);
    try { await api.archiveContent(c.id, !c.archived); pushToast({ text: c.archived ? 'Template restored.' : 'Template archived.' }); onChanged?.(); }
    catch (e) { setErr(msg(e, 'Could not change this template.')); } finally { setBusy(null); }
  }
  return (
    <>
      {err && <Alert>{err}</Alert>}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((c) => (
          <li key={c.id} className={`${cell} flex flex-col justify-between gap-3`}>
            <div className="flex gap-3">
              {wide && api && <Thumb api={api} id={c.id} name={c.name} />}
              <div className="grid min-w-0 content-start gap-1">
                <a href={messageHref(c.id)} className={`${link} break-words text-lg`}>{c.name}</a>
                <div className="flex flex-wrap items-center gap-2">{c.kind ? <Badge tone="plain">{KIND_LABEL[c.kind]}</Badge> : <Badge tone="plain">No kind yet</Badge>}</div>
                <span className={`text-sm ${muted}`}>{c.current_version ? `Version ${c.current_version}` : 'Nothing saved yet'} · edited {when(c.updated_at)}</span>
                <div className="flex flex-wrap items-center gap-2">{c.archived && <Badge tone="plain">Archived</Badge>}<IdChip id={c.id} label="Template ID" /></div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {c.current_version && !c.archived
                ? <a href={templateUseHref(c.id)} className={`${primary} inline-flex items-center`}>Use this template</a>
                : <span className={`text-sm ${muted}`}>{c.archived ? 'Restore it to use it.' : 'Save it once to use it.'}</span>}
              <div className="flex flex-wrap items-center gap-2">
                <a href={messageHref(c.id)} className={`${secondary} inline-flex items-center`}>Edit</a>
                {api && (
                  <details className="relative">
                    <summary className={`${secondary} inline-flex cursor-pointer list-none items-center`} aria-label={`More for ${c.name}`}>More</summary>
                    <div className="absolute right-0 z-20 mt-1 grid min-w-44 gap-1 rounded-lg border border-neutral-300 bg-white p-2 shadow dark:border-neutral-700 dark:bg-neutral-900">
                      <BusyButton variant="secondary" busy={busy === `dup:${c.id}`} busyLabel="Copying…" onClick={() => duplicate(c)}>Duplicate</BusyButton>
                      <BusyButton variant="secondary" busy={busy === `arc:${c.id}`} busyLabel="Working…" onClick={() => archive(c)}>{c.archived ? 'Restore' : 'Archive'}</BusyButton>
                    </div>
                  </details>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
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

/** A starter gives a new layout, then a message on it (empty words). A layout that exists already gives just the message. */
function NewTemplate({ api, starters, layouts, start, onStart, onClose }: { api: MailApi; starters: Starter[]; layouts: Template[]; start: StartFrom | null; onStart: (s: StartFrom) => void; onClose: () => void }) {
  const router = useRouter();
  const usable = layouts.filter((t) => !t.archived && !needsApproval(t));
  const kindOf = (s: StartFrom | null): Kind | null => (s ? (s.kind === 'starter' ? starters.find((x) => x.key === s.key)?.kind : layouts.find((x) => x.id === s.id)?.kind) ?? null : null);
  // Nothing is chosen until the person picks (or arrives from a layout, which already has a kind).
  const [kind, setKind] = useState<Kind | null>(kindOf(start));
  const ofKind = (k: Kind | null): StartFrom | null => {
    const st = starters.find((x) => x.kind === k);
    const ly = usable.find((x) => x.kind === k);
    return st ? { kind: 'starter', key: st.key } : ly ? { kind: 'layout', id: ly.id } : null;
  };
  const from = kind && start && kindOf(start) === kind ? start : ofKind(kind);
  function pick(k: Kind) { setKind(k); const f = ofKind(k); if (f) onStart(f); }
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Made so far, so a retry after a failed step does not make the layout or the message twice.
  const made = useRef<{ for: string; layout?: { id: string; version: string }; content?: string }>({ for: '' });
  async function create() {
    if (!from) return;
    const key = `${startValue(from)}|${name.trim()}`;
    if (made.current.for !== key) made.current = { for: key };
    const m = made.current;
    setBusy(true); setErr(null);
    try {
      if (!m.layout) {
        if (from.kind === 'starter') {
          const r = (await api.createTemplate({ name: name.trim(), starter_key: from.key })).data as { template: { id: string }; version: { id: string } };
          m.layout = { id: r.template.id, version: r.version.id };
          if (kind === 'guaranteed') {
            // A service layout cannot hold words until an admin approves it, so stop at the layout.
            pushToast({ text: 'Service layout made. An admin must approve it before you can write the template.' });
            router.push(layoutHref(r.template.id));
            return;
          }
        } else {
          const r = await api.template(from.id);
          if (!r.data.version) throw new Error('This layout has no saved version.');
          m.layout = { id: from.id, version: r.data.version.id };
        }
      }
      if (!m.content) {
        m.content = (await api.createContent(name.trim())).data.id;
        await api.saveContentVersion(m.content, { subject: '', preheader: '', slots: {}, email_template_version_id: m.layout.version });
      }
      pushToast({ text: 'Template made.' });
      router.push(messageHref(m.content, m.layout.id));
    } catch (e) { setErr(msg(e, 'Could not make the template.')); setBusy(false); }
  }
  const chosenStarter = from?.kind === 'starter' ? starters.find((s) => s.key === from.key) : null;
  return (
    <form className={card} aria-label="New template" onSubmit={(e) => { e.preventDefault(); if (name.trim() && kind) void create(); }}>
      <h2 className="text-lg font-semibold">New template</h2>
      <KindPicker value={kind} onChange={pick} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Name (only staff see it)"><input className={field} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Labeled>
        <Labeled label="Start from">
          <select className={field} value={from ? startValue(from) : ''} onChange={(e) => { const s = parseStart(e.target.value); if (s) onStart(s); }}>
            {starters.some((s) => s.kind === kind) && <optgroup label="Empty starting points">{starters.filter((s) => s.kind === kind).map((s) => <option key={s.key} value={`starter:${s.key}`}>{s.name}</option>)}</optgroup>}
            {usable.some((t) => t.kind === kind) && <optgroup label="Layouts I already have">{usable.filter((t) => t.kind === kind).map((t) => <option key={t.id} value={`layout:${t.id}`}>{t.name} ({KIND_LABEL[t.kind]})</option>)}</optgroup>}
          </select>
        </Labeled>
      </div>
      {chosenStarter?.description && <p className={`text-sm ${muted}`}>{chosenStarter.description}</p>}
      {!kind && <p className={`text-sm ${muted}`}>Choose what kind of email this is first.</p>}
      {kind && !from && <p className={`text-sm ${muted}`}>There is no starting point for this kind yet.</p>}
      {kind === 'guaranteed' && from?.kind === 'starter' && <p className={`text-sm ${muted}`}>This makes a service layout. An admin approves it, then you write the template.</p>}
      {err && <Alert>{err}</Alert>}
      <ButtonRow
        back={<button type="button" className={secondary} onClick={onClose}>Back</button>}
        main={<BusyButton type="submit" busy={busy} busyLabel="Making…" disabled={!name.trim() || !from || !kind}>Make template</BusyButton>}
      />
    </form>
  );
}

/** Old addresses of this page: ?view=layouts moves to the layouts page, ?view=messages (and ?layout=) opens the library. */
function useOldView(viewParam: string | null, layoutParam: string | null): boolean {
  const kind = oldView(viewParam);
  useEffect(() => {
    if (kind === 'layouts') {
      const r = stubTarget(window.location.search, { to: TEMPLATE_LAYOUTS, keep: ['archived'] });
      if (r.ok) window.location.replace(r.href);
    } else if (kind === 'messages') setParams({ view: null, ...(layoutParam ? { new: '1', start: `layout:${layoutParam}`, layout: null } : {}) });
  }, [kind, layoutParam]);
  return kind === 'unknown';
}

/**
 * The template library. Address: ?tab=mine|starters&q=&archived=1&page=&new=1&start=starter:<key>|layout:<id>
 * A template is a saved message (subject, preview line, words) on a layout. Nothing here sends mail.
 */
export default function TemplatesPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [tabParam, setTab] = useQueryParam('tab');
  const tab = tabParam === 'starters' ? 'starters' : 'mine';
  const [q, setQ] = useQueryParam('q');
  const [pageParam, setPage] = useQueryParam('page');
  const [arch, setArch] = useQueryParam('archived');
  const archived = arch === '1';
  const [newParam] = useQueryParam('new');
  const [startParam] = useQueryParam('start');
  const [viewParam] = useQueryParam('view');
  const [layoutParam] = useQueryParam('layout');
  const unknownView = useOldView(viewParam, layoutParam);
  const contents = useLoad(() => api.contents(archived), [api, archived]);
  const layouts = useLoad(() => api.templates({ archived: false }), [api]);
  const starters = useLoad(() => api.starters(), [api]);
  const marketing = (starters.data?.data ?? []).filter((s) => s.kind === 'marketing');
  const allStarters = starters.data?.data ?? [];
  const open = newParam === '1';
  const start = startParam ? parseStart(startParam) : null;
  const closeNew = () => setParams({ new: null, start: null, layout: null });
  const list = pageOf(matchName(contents.data?.data ?? [], q), Number(pageParam) || 1);
  const newBox = useRef<HTMLDivElement>(null);
  useReveal(newBox, open);
  return (
    <PeoplePage title="Templates" linkParams={{ tab: tab === 'mine' ? null : tab, q, archived: archived ? '1' : null, page: list.page > 1 ? String(list.page) : null, new: open ? '1' : null, start: open ? startParam : null }}
      actions={<button type="button" className={primary} onClick={() => setParams({ new: '1' })}>New template</button>}>
      <p className={muted}>A template is a saved email: the subject, the preview line and the words. Start a new email from one. Nothing here sends mail.</p>
      {unknownView && <Alert>This link could not be matched. The library is below.</Alert>}
      {open && (
        <div ref={newBox} className={REVEAL_MARGIN}>
          {starters.data && layouts.data
            ? <NewTemplate api={api} starters={allStarters} layouts={layouts.data.data} start={start ?? (layoutParam ? { kind: 'layout', id: layoutParam } : null)} onStart={(s) => setParams({ start: startValue(s) })} onClose={closeNew} />
            : <LoadState busy={starters.busy || layouts.busy} error={starters.error ?? layouts.error} onRetry={() => { starters.reload(); layouts.reload(); }} message="Loading the starting points" />}
        </div>
      )}
      <div role="tablist" aria-label="Mine or starting points" className="flex gap-1 border-b border-neutral-300 dark:border-neutral-700">
        {(['mine', 'starters'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setParams({ tab: t === 'mine' ? null : t, page: null })}
            className={`min-h-11 px-4 text-sm font-medium ${tab === t ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{t === 'mine' ? 'Mine' : 'Starting points'}</button>
        ))}
      </div>
      {tab === 'mine' && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Labeled label="Search by name" className="min-w-0 grow"><input className={field} type="search" value={q ?? ''} onChange={(e) => { setQ(e.target.value || null); setPage(null); }} /></Labeled>
            <label className="inline-flex min-h-11 items-center gap-2 self-end text-sm"><input type="checkbox" className="size-5" checked={archived} onChange={(e) => { setArch(e.target.checked ? '1' : null); setPage(null); }} /> Show archived</label>
          </div>
          <LoadState busy={contents.busy} error={contents.error} onRetry={contents.reload} message="Loading templates" />
          {!contents.busy && !contents.error && (
            contents.data?.data.length
              ? (list.rows.length
                ? <MessageRows rows={list.rows} api={api} onChanged={contents.reload} />
                : <p className={`${card} ${muted}`}>No template matches that search.</p>)
              : <p className={`${card} ${muted}`}>No templates yet. Start from an empty starting point, or press New template.</p>
          )}
          {list.pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-2">
              <button type="button" className={secondary} disabled={list.page <= 1} onClick={() => setPage(list.page - 1 > 1 ? String(list.page - 1) : null)}>Back</button>
              <span className={muted}>Page {list.page} of {list.pages} ({LIBRARY_PAGE} a page)</span>
              <button type="button" className={secondary} disabled={list.page >= list.pages} onClick={() => setPage(String(list.page + 1))}>Next</button>
            </nav>
          )}
        </>
      )}
      {tab === 'starters' && (
        <>
          <p className={muted}>Empty starting points. Add your words after.</p>
          <LoadState busy={starters.busy} error={starters.error} onRetry={starters.reload} message="Loading starting points" />
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {marketing.map((s) => (
              <li key={s.key} className={`${cell} flex flex-col justify-between gap-3`}>
                <div className="grid gap-1"><h2 className="text-lg font-semibold">{s.name}</h2>{s.description && <p className={`text-sm ${muted}`}>{s.description}</p>}</div>
                <button type="button" className={`${primary} justify-self-start`} onClick={() => setParams({ new: '1', start: startValue({ kind: 'starter', key: s.key }) })}>Start with this</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {admin && <a href={TEMPLATE_LAYOUTS} className={`${link} justify-self-start text-sm`}>Advanced: layouts</a>}
    </PeoplePage>
  );
}

/** The layouts (the MJML shell of an email). Admin, advanced. The one place the word Layout stays. Address: ?archived=1 */
export function LayoutsPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [arch, setArch] = useQueryParam('archived');
  const archived = arch === '1';
  const layouts = useLoad(() => api.templates({ archived }), [api, archived]);
  const starters = useLoad(() => api.starters(), [api]);
  return (
    <PeoplePage title="Layouts (advanced)" linkParams={{ archived: archived ? '1' : null }} actions={<a href={TEMPLATES} className={`${secondary} inline-flex items-center`}>All templates</a>}>
      <p className={muted}>A layout is the look of an email: header, button, footer. A template puts words into a layout. Only admins approve a service message layout.</p>
      <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={archived} onChange={(e) => setArch(e.target.checked ? '1' : null)} /> Show archived</label>
      <LoadState busy={layouts.busy} error={layouts.error} onRetry={layouts.reload} message="Loading layouts" />
      {!layouts.busy && !layouts.error && <LayoutRows rows={layouts.data?.data ?? []} />}
      {!layouts.error && <NewLayout api={api} starters={starters.data?.data ?? []} onDone={layouts.reload} />}
    </PeoplePage>
  );
}
