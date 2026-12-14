'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import IdChip from '../IdChip';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { LintPanel, PreviewFrame, SizeToggle } from './parts';
import { contentBody, mailApi, namesFor, parseSize, slotField, type ContentVersion, type Lint, type Preview } from '../../lib/mail-api';

const PREVIEW_DELAY_MS = 500;

/**
 * Write the words of a message. The fields come from the layout's slots. The preview is drawn by the mail service
 * (the same code that sends), so what you see is what goes out. Saving makes a new version.
 * Address: ?id=<message>&layout=<layout id, to start from its newest version>&size=phone|desktop
 */
export default function MessageEdit() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const [layoutId] = useQueryParam('layout');
  const [sizeParam, setSize] = useQueryParam('size');
  const size = parseSize(sizeParam);
  const msgLoad = useLoad(() => (id ? api.content(id) : Promise.resolve(null)), [api, id]);
  const layoutLoad = useLoad(() => (layoutId ? api.template(layoutId) : Promise.resolve(null)), [api, layoutId]);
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
      msgLoad.reload();
    } catch (e) { setErr(msg(e, 'Could not save this message.')); } finally { setBusy(false); }
  }

  const missing = ready && !id;
  const notFound = msgLoad.error instanceof ApiError && (msgLoad.error.status === 404 || msgLoad.error.status === 400) && !!msgLoad.error.code;
  const body = () => {
    if (missing) return <NotFoundPanel what="message" id="(none in the address)" backHref="/mail/templates/?view=messages" backLabel="Back to messages" />;
    if (notFound && id) return <NotFoundPanel what="message" id={id} backHref="/mail/templates/?view=messages" backLabel="Back to messages" />;
    if (!content) return <LoadState busy={msgLoad.busy || !ready} error={msgLoad.error} onRetry={msgLoad.reload} message="Loading this message" />;
    if (!layoutVersionId) return <LoadState busy={layoutLoad.busy} error={layoutLoad.error} onRetry={layoutLoad.reload} message="Loading the layout" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="plain">{content.current_version ? `Saved version ${content.current_version}` : 'Nothing saved yet'}</Badge>
          <span className={`text-sm ${muted}`}>Layout version</span><IdChip id={layoutVersionId} label="Layout version ID" />
          {layout && <a href={`/mail/templates/edit/?id=${encodeURIComponent(layout.template.id)}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-2">Open the layout</a>}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <form className={card} aria-label="Write the message" onSubmit={(e) => { e.preventDefault(); void save(); }}>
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
            <BusyButton type="submit" busy={busy} busyLabel="Saving…" className="justify-self-start">Save as a new version</BusyButton>
            {err && <Alert>{err}</Alert>}
            <div ref={resultRef}>{result && (<div className="grid gap-2"><p role="status" className="font-medium">Saved as version {result.version}.</p><LintPanel lint={result.lint} /></div>)}</div>
          </form>
          <section className={card} aria-label="Preview">
            <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Preview</h2><SizeToggle size={size} onSize={(s) => setSize(s === 'phone' ? null : s)} /></div>
            <LoadState busy={pBusy} error={pErr} onRetry={() => setSlots({ ...slots })} message="Drawing the preview" />
            {preview && <p className="text-sm"><span className="font-medium">Subject:</span> {preview.subject}</p>}
            {preview && <PreviewFrame html={preview.html} size={size} />}
            {preview && <LintPanel lint={preview.lint} />}
            {preview && <details><summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Plain-text version</summary><pre className="whitespace-pre-wrap break-words text-sm">{preview.text}</pre></details>}
          </section>
        </div>
      </>
    );
  };
  return (
    <PeoplePage title={content ? content.name : 'Message'} id={id ?? undefined} idLabel="Message ID" linkParams={{ id, layout: layoutId, size: size === 'phone' ? null : size }}
      actions={<a href="/mail/templates/?view=messages" className={`${secondary} inline-flex items-center`}>All messages</a>}>
      {body()}
    </PeoplePage>
  );
}
