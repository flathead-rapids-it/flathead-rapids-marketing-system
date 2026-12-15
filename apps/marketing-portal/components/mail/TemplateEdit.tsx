'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { Alert, msg, primary, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { BusyButton, LintPanel, PreviewFrame, SizeToggle, Confirm, useIsAdmin } from './parts';
import { startValue } from '../../lib/mail-api-templates';
import { TEMPLATES, TEMPLATE_LAYOUTS } from '../../lib/mail-routes';
import { KIND_LABEL, KIND_MEANS, lintSummary, mailApi, needsApproval, parseSize, type Lint, type MailApi, type Preview, type TemplateVersion } from '../../lib/mail-api';

function Versions({ id, kind, api, admin, reloadKey, onChanged }: { id: string; kind: 'marketing' | 'guaranteed'; api: MailApi; admin: boolean; reloadKey: number; onChanged: () => void }) {
  const list = useLoad(() => api.templateVersions(id), [api, id, reloadKey]);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function approve(n: number) {
    setBusy(n); setErr(null);
    try { await api.approveVersion(id, n); pushToast({ text: `Version ${n} approved.` }); list.reload(); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not approve this version.')); } finally { setBusy(null); }
  }
  const rows: TemplateVersion[] = list.data?.data ?? [];
  return (
    <section className={card} aria-label="Versions">
      <h2 className="text-lg font-semibold">Versions</h2>
      <p className={`text-sm ${muted}`}>A saved version never changes. A change is a new version.</p>
      <LoadState busy={list.busy} error={list.error} onRetry={list.reload} message="Loading versions" />
      <ul className="grid gap-2">
        {rows.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-300 p-3 dark:border-neutral-700">
            <div className="grid gap-1">
              <span className="font-medium">Version {v.version}{v.note ? `: ${v.note}` : ''}</span>
              <span className={`text-sm ${muted}`}>{lintSummary(v.lint)} · saved {when(v.created_at)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {kind === 'guaranteed' && (v.approved_by ? <Badge tone="ok">Approved</Badge> : <Badge tone="warn">Waiting for an admin</Badge>)}
              <IdChip id={v.id} label="Version ID" />
              {kind === 'guaranteed' && !v.approved_by && admin && (
                <Confirm text={`Approve version ${v.version}? A service message skips opt-outs, so check the words and the layout first.`} yes="Yes, approve" busy={busy === v.version} onYes={() => approve(v.version)}>
                  {(open) => <button type="button" className={secondary} onClick={open}>Approve</button>}
                </Confirm>
              )}
            </div>
          </li>
        ))}
      </ul>
      {err && <Alert>{err}</Alert>}
    </section>
  );
}

/** One layout: a sample preview, its versions, and a box to save a new version of its MJML code. */
export default function TemplateEdit() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [id, , ready] = useQueryParam('id');
  const [sizeParam, setSize] = useQueryParam('size');
  const size = parseSize(sizeParam);
  const load = useLoad(() => (id ? api.template(id) : Promise.resolve(null)), [api, id]);
  const t = load.data?.data.template ?? null;
  const ver = load.data?.data.version ?? null;
  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;

  const [versionKey, setVersionKey] = useState(0);
  const [code, setCode] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<Lint | null>(null);
  const savedRef = useRef<HTMLDivElement>(null);
  useReveal(savedRef, saved);
  const fullVer = useLoad(() => (id && t ? api.templateVersion(id, t.current_version) : Promise.resolve(null)), [api, id, t?.current_version, versionKey]);
  const mjml = fullVer.data?.data.mjml ?? '';
  useEffect(() => { if (fullVer.data) setCode(fullVer.data.data.mjml ?? ''); }, [fullVer.data]);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [pErr, setPErr] = useState<unknown>(null);
  const [pBusy, setPBusy] = useState(false);
  const versionId = fullVer.data?.data.id;
  useEffect(() => {
    if (!versionId) return;
    let live = true;
    setPBusy(true); setPErr(null);
    api.preview({ template_version_id: versionId }).then((r) => { if (live) setPreview(r.data); }, (e) => { if (live) setPErr(e); }).finally(() => { if (live) setPBusy(false); });
    return () => { live = false; };
  }, [api, versionId]);

  async function saveVersion() {
    if (!id || code === null) return;
    setBusy(true); setErr(null); setSaved(null);
    try {
      const r = await api.saveTemplateVersion(id, { mjml: code, note: note.trim() || undefined });
      setSaved(r.data.lint); setNote(''); setVersionKey((k) => k + 1); load.reload();
      pushToast({ text: `Version ${r.data.version} saved.` });
    } catch (e) { setErr(msg(e, 'Could not save. The layout code may be broken.')); } finally { setBusy(false); }
  }

  const body = () => {
    if (missing) return <NotFoundPanel what="layout" id="(none in the address)" backHref={TEMPLATE_LAYOUTS} backLabel="Back to layouts" />;
    if (notFound && id) return <NotFoundPanel what="layout" id={id} backHref={TEMPLATE_LAYOUTS} backLabel="Back to layouts" />;
    if (!t) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this layout" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="plain">{KIND_LABEL[t.kind]}</Badge><Badge tone="plain">Version {t.current_version}</Badge>
          {needsApproval({ kind: t.kind, approved_by: ver?.approved_by ?? null }) && <Badge tone="warn">Waiting for an admin</Badge>}
          {t.archived && <Badge tone="plain">Archived</Badge>}
        </div>
        <p className={muted}>{KIND_MEANS[t.kind]}</p>
        <div className="flex flex-wrap gap-2">
          <a href={`${TEMPLATES}?new=1&start=${encodeURIComponent(startValue({ kind: 'layout', id: t.id }))}`} className={`${primary} inline-flex items-center`}>Write a template with this layout</a>
          <BusyButton variant="secondary" busy={busy} onClick={async () => { await api.archiveTemplate(t.id, !t.archived).then(() => { pushToast({ text: t.archived ? 'Layout restored.' : 'Layout archived.' }); load.reload(); }, (e) => setErr(msg(e, 'Could not change this layout.'))); }}>{t.archived ? 'Restore layout' : 'Archive layout'}</BusyButton>
        </div>
        <section className={card} aria-label="Preview">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Preview with example words</h2><SizeToggle size={size} onSize={(s) => setSize(s === 'phone' ? null : s)} /></div>
          <LoadState busy={pBusy} error={pErr} onRetry={() => setVersionKey((k) => k + 1)} message="Drawing the preview" />
          {preview && <PreviewFrame html={preview.html} size={size} />}
          {preview && <LintPanel lint={preview.lint} />}
        </section>
        <Versions id={t.id} kind={t.kind} api={api} admin={admin} reloadKey={versionKey} onChanged={load.reload} />
        <section className={card} aria-label="Layout code">
          <h2 className="text-lg font-semibold">Layout code (advanced)</h2>
          <p className={`text-sm ${muted}`}>
            <a className="hit underline" href="https://documentation.mjml.io/" target="_blank" rel="noopener noreferrer">MJML code<span className="sr-only"> (MJML documentation, opens in a new tab)</span></a>
            {' '}(<a className="hit underline" href="https://mjml.io/try-it-live" target="_blank" rel="noopener noreferrer">Try MJML live<span className="sr-only"> (opens in a new tab)</span></a>). Keep the <code>{'{{slot:name}}'}</code> markers: they are the places a message fills in. Saving makes a new version{t.kind === 'guaranteed' ? ' that an admin must approve before use' : ''}.</p>
          <LoadState busy={fullVer.busy} error={fullVer.error} onRetry={fullVer.reload} message="Loading the code" />
          {code !== null && (
            <>
              <Labeled label="MJML code"><textarea className={`${field} min-h-72 py-2 font-mono text-sm`} value={code} spellCheck={false} onChange={(e) => setCode(e.target.value)} /></Labeled>
              <Labeled label="What changed (short note)"><input className={field} value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} /></Labeled>
              <BusyButton busy={busy} busyLabel="Saving…" disabled={!code.trim() || code === mjml} onClick={saveVersion} className="justify-self-start">Save as a new version</BusyButton>
            </>
          )}
          <div ref={savedRef}>{saved && <LintPanel lint={saved} />}</div>
          {err && <Alert>{err}</Alert>}
        </section>
      </>
    );
  };
  return (
    <PeoplePage title={t ? t.name : 'Layout'} id={id ?? undefined} idLabel="Layout ID" linkParams={{ id, size: size === 'phone' ? null : size }}
      actions={<a href={TEMPLATE_LAYOUTS} className={`${secondary} inline-flex items-center`}>All layouts</a>}>
      {body()}
    </PeoplePage>
  );
}
