'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { Alert, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import IdChip from '../IdChip';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { BusyButton, LintPanel, PreviewFrame, SizeToggle, useIsAdmin } from './parts';
import { KindPicker } from './KindPicker';
import { KIND_LABEL, contentBody, mailApi, namesFor, needsApproval, parseSize, slotField, type ContentVersion, type Kind, type Lint, type Preview } from '../../lib/mail-api';
import { contentVersions, isDirty, noLayoutHelp, templateUseHref } from '../../lib/mail-api-templates';
import { TEMPLATES, layoutHref } from '../../lib/mail-routes';

const PREVIEW_DELAY_MS = 500;

/**
 * Write the words of a message. The fields come from the layout's slots. The preview is drawn by the mail service
 * (the same code that sends), so what you see is what goes out. Saving makes a new version.
 * Address: ?id=<message>&layout=<layout id, to start from its newest version>&size=phone|desktop&preview=1 (phone: the full screen preview)
 */
export default function MessageEdit() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const admin = useIsAdmin();
  const [layoutId, setLayoutId] = useQueryParam('layout');
  const [sizeParam, setSize] = useQueryParam('size');
  const [previewParam, setPreviewParam] = useQueryParam('preview');
  const size = parseSize(sizeParam);
  const fullPreview = previewParam === '1';
  const layoutList = useLoad(() => api.templates({ archived: false }), [api]);
  const msgLoad = useLoad(() => (id ? api.content(id) : Promise.resolve(null)), [api, id]);
  const layoutLoad = useLoad(() => (layoutId ? api.template(layoutId) : Promise.resolve(null)), [api, layoutId]);
  const versions = useLoad(() => (id ? contentVersions(shared, id) : Promise.resolve(null)), [shared, id]);
  const content = msgLoad.data?.data.content ?? null;
  const saved: ContentVersion | null = msgLoad.data?.data.version ?? null;
  const layout = layoutLoad.data?.data ?? null;
  const layoutVersionId = layout?.version?.id ?? saved?.email_template_version_id ?? null;

  const [layoutMjml, setLayoutMjml] = useState<string | null>(null);
  useEffect(() => {
    setLayoutMjml(null);
    if (!layout?.template || !layout.version) return;
    let live = true;
    api.templateVersion(layout.template.id, layout.version.version).then((r) => { if (live) setLayoutMjml(r.data.mjml ?? ''); }, () => {});
    return () => { live = false; };
  }, [api, layout?.template?.id, layout?.version?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const names = useMemo(() => namesFor(layoutMjml, saved), [layoutMjml, saved]);
  const [subject, setSubject] = useState('');
  const [preheader, setPreheader] = useState('');
  const [slots, setSlots] = useState<Record<string, string>>({});
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!msgLoad.data || loadedFor === (saved?.id ?? 'none')) return;
    setLoadedFor(saved?.id ?? 'none');
    setSubject(saved?.subject ?? ''); setPreheader(saved?.preheader ?? ''); setSlots({ ...(saved?.body?.slots ?? {}) });
  }, [msgLoad.data, saved, loadedFor]);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [pErr, setPErr] = useState<unknown>(null);
  const [pBusy, setPBusy] = useState(false);
  const turn = useRef(0);
  useEffect(() => {
    if (!layoutVersionId || !names.length) return;
    const mine = ++turn.current;
    const timer = setTimeout(() => {
      setPBusy(true); setPErr(null);
      api.preview({ template_version_id: layoutVersionId, content: contentBody({ subject, preheader, slots, names }) })
        .then((r) => { if (mine === turn.current) setPreview(r.data); }, (e) => { if (mine === turn.current) setPErr(e); })
        .finally(() => { if (mine === turn.current) setPBusy(false); });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [api, layoutVersionId, names, subject, preheader, slots]);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ version: number; lint: Lint | null } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useReveal(resultRef, result);
  async function save() {
    if (!id || !layoutVersionId) return;
    setBusy(true); setErr(null); setResult(null);
    try {
      const r = await api.saveContentVersion(id, { ...contentBody({ subject, preheader, slots, names }), email_template_version_id: layoutVersionId });
      setResult({ version: r.data.version, lint: r.data.lint });
      pushToast({ text: `Saved as version ${r.data.version}.` });
      msgLoad.reload(); versions.reload();
    } catch (e) { setErr(msg(e, 'Could not save this message.')); } finally { setBusy(false); }
  }

  const formRef = useRef<HTMLFormElement>(null);
  const [loadTick, setLoadTick] = useState(0);
  useReveal(formRef, loadTick);
  function fromVersion(v: ContentVersion) {
    setSubject(v.subject); setPreheader(v.preheader); setSlots({ ...(v.body?.slots ?? {}) });
    setLoadTick((n) => n + 1);
    pushToast({ text: `Version ${v.version} is in the form. Save to keep it as a new version.` });
  }
  const overlayRef = useRef<HTMLDivElement>(null);
  useReveal(overlayRef, fullPreview);
  useEffect(() => {
    if (!fullPreview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreviewParam(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullPreview, setPreviewParam]);

  const missing = ready && !id;
  const notFound = msgLoad.error instanceof ApiError && (msgLoad.error.status === 404 || msgLoad.error.status === 400) && !!msgLoad.error.code;
  const dirty = isDirty({ subject, preheader, slots }, saved, names);
  const kindNow: Kind | null = layout?.template.kind ?? content?.kind ?? null;
  const [noneFor, setNoneFor] = useState<Kind | null>(null);
  function changeKind(k: Kind) {
    const to = usable.find((t) => t.kind === k);
    setNoneFor(to ? null : k);
    if (to) setLayoutId(to.id);
  }
  const usable = (layoutList.data?.data ?? []).filter((t) => !t.archived && !needsApproval(t));
  const previewPane = (
    <section className={card} aria-label="Preview">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Preview</h2><SizeToggle size={size} onSize={(s) => setSize(s === 'phone' ? null : s)} /></div>
      <LoadState busy={pBusy} error={pErr} onRetry={() => setSlots({ ...slots })} message="Drawing the preview" />
      {preview && <p className="text-sm"><span className="font-medium">Subject:</span> {preview.subject}</p>}
      {preview && preview.preheader && <p className="text-sm"><span className="font-medium">Preview line:</span> {preview.preheader}</p>}
      {preview && <PreviewFrame html={preview.html} size={size} />}
      {preview && <LintPanel lint={preview.lint} />}
      {preview && <details><summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Plain-text version</summary><pre className="whitespace-pre-wrap break-words text-sm">{preview.text}</pre></details>}
    </section>
  );
  const body = () => {
    if (missing) return <NotFoundPanel what="template" id="(none in the address)" backHref={TEMPLATES} backLabel="Back to templates" />;
    if (notFound && id) return <NotFoundPanel what="template" id={id} backHref={TEMPLATES} backLabel="Back to templates" />;
    if (!content) return <LoadState busy={msgLoad.busy || !ready} error={msgLoad.error} onRetry={msgLoad.reload} message="Loading this template" />;
    if (!layoutVersionId) return <LoadState busy={layoutLoad.busy} error={layoutLoad.error} onRetry={layoutLoad.reload} message="Loading the layout" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="plain">{content.current_version ? `Saved version ${content.current_version}` : 'Nothing saved yet'}</Badge>
          {content.archived && <Badge tone="plain">Archived</Badge>}
        </div>
        <section className={card} aria-label="Kind of email">
          <KindPicker value={kindNow} onChange={changeKind} />
          {noneFor && (() => { const h = noLayoutHelp(noneFor, layoutList.data?.data ?? []); return <Alert>{h.text} <a href={h.href} className="underline underline-offset-2">{h.link}</a></Alert>; })()}
          {!noneFor && kindNow && kindNow !== (content.kind ?? null) && <p className={`text-sm ${muted}`}>Save to move this template to &quot;{KIND_LABEL[kindNow]}&quot;. The words stay.</p>}
        </section>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="grid content-start gap-4">
            <form id="message-form" ref={formRef} className={card} aria-label="Write the template" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <h2 className="text-lg font-semibold">Words</h2>
              <Labeled label="Subject"><input className={field} value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} /></Labeled>
              <Labeled label="Preview line (shown after the subject in the inbox)"><input className={field} value={preheader} maxLength={300} onChange={(e) => setPreheader(e.target.value)} /></Labeled>
              {names.map((n) => {
                const f = slotField(n);
                return (
                  <Labeled key={n} label={f.label}>
                    {f.multiline
                      ? <textarea className={`${field} min-h-32 py-2`} value={slots[n] ?? ''} onChange={(e) => setSlots({ ...slots, [n]: e.target.value })} />
                      : <input className={field} type={f.type === 'url' ? 'url' : 'text'} inputMode={f.type === 'url' ? 'url' : undefined} value={slots[n] ?? ''} onChange={(e) => setSlots({ ...slots, [n]: e.target.value })} />}
                  </Labeled>
                );
              })}
              {!names.length && <p className={muted}>This layout has no places to fill in.</p>}
              <p className={`text-sm ${muted}`}>Use <code>{'{{first_name|there}}'}</code> to greet a person by name. A blank line starts a new paragraph. Do not put a child&apos;s full name in the subject.</p>
              {err && <Alert>{err}</Alert>}
              <div ref={resultRef}>{result && (<div className="grid gap-2"><p role="status" className="font-medium">Saved as version {result.version}.</p><LintPanel lint={result.lint} /></div>)}</div>
            </form>
            {admin && (
              <details className={card}>
                <summary className="min-h-11 cursor-pointer py-2 font-semibold">Advanced: layout</summary>
                <Labeled label="Layout (the look)">
                  <select className={field} value={layout?.template.id ?? ''} onChange={(e) => setLayoutId(e.target.value || null)}>
                    {layout && !usable.some((t) => t.id === layout.template.id) && <option value={layout.template.id}>{layout.template.name}</option>}
                    {usable.map((t) => <option key={t.id} value={t.id}>{t.name} ({KIND_LABEL[t.kind]})</option>)}
                  </select>
                </Labeled>
                <p className={`text-sm ${muted}`}>A new layout takes effect when you save. The words stay.</p>
                {layout && <a href={layoutHref(layout.template.id)} className="inline-flex min-h-11 items-center text-sm underline underline-offset-2">Open the layout</a>}
              </details>
            )}
            <section className={card} aria-label="Versions">
              <h2 className="text-lg font-semibold">Versions</h2>
              <p className={`text-sm ${muted}`}>A saved version never changes. Saving makes a new one.</p>
              <LoadState busy={versions.busy} error={versions.error} onRetry={versions.reload} message="Loading versions" />
              <ul className="grid gap-2">
                {(versions.data?.data ?? []).map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
                    <div className="grid min-w-0 gap-1"><span className="font-medium">Version {v.version}{v.version === content.current_version ? ' (newest)' : ''}</span><span className={`break-words text-sm ${muted}`}>{v.subject || 'No subject'} · saved {when(v.created_at)}</span></div>
                    <div className="flex flex-wrap items-center gap-2"><IdChip id={v.id} label="Version ID" /><button type="button" className={secondary} onClick={() => fromVersion(v)}>Put in the form</button></div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="hidden lg:sticky lg:top-28 lg:block lg:self-start">{previewPane}</div>
        </div>
        <div className="sticky z-20 -mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-300 bg-white px-4 py-2 dark:border-neutral-700 dark:bg-neutral-950" style={{ bottom: 'var(--tabbar-space, 0px)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`${secondary} lg:hidden`} onClick={() => setPreviewParam('1')}>Preview</button>
            {content.current_version && !dirty && !content.archived
              ? <a href={templateUseHref(content.id)} className={`${secondary} inline-flex items-center`}>Use in a new email</a>
              : <button type="button" disabled className={secondary} title={content.archived ? 'Restore it first' : 'Save your changes first'}>Use in a new email</button>}
            <span role="status" className={`text-sm ${muted}`}>{dirty ? 'Unsaved changes' : content.current_version ? 'Saved' : ''}</span>
          </div>
          <BusyButton type="submit" form="message-form" busy={busy} busyLabel="Saving…" disabled={!dirty && !!content.current_version}>Save</BusyButton>
        </div>
        {fullPreview && (
          <div ref={overlayRef} role="dialog" aria-modal="true" aria-label="Preview" className="fixed inset-0 z-50 grid content-start gap-3 overflow-auto bg-white p-4 dark:bg-neutral-950 lg:hidden">
            <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">Preview</h2><button type="button" className={secondary} onClick={() => setPreviewParam(null)}>Close</button></div>
            {previewPane}
          </div>
        )}
      </>
    );
  };
  return (
    <PeoplePage title={content ? content.name : 'Template'} id={id ?? undefined} idLabel="Template ID" linkParams={{ id, layout: layoutId, size: size === 'phone' ? null : size, preview: fullPreview ? '1' : null }}
      actions={<a href={TEMPLATES} className={`${secondary} inline-flex items-center`}>All templates</a>}>
      {body()}
    </PeoplePage>
  );
}
