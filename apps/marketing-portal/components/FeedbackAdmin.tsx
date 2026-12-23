'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from './AuthProvider';
import { useApi } from './Shell';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import NotFound from './NotFound';
import Skeleton from './Skeleton';
import { PAGE_SHELL } from './PageShell';
import { useQueryParam } from './useQueryParam';
import { BusyButton, Alert, input, msg, secondary } from './ui';
import { pushToast } from '../lib/toast';
import { ApiError } from '../lib/api';
import {
  FEEDBACK_ADMIN_HREF, NOTE_MAX, STATUS_CHIP, STATUS_LABEL, STATUS_ORDER, isStatus, moodFace, moodLabel, safeHref,
  type FeedbackDetail, type FeedbackRow, type FeedbackStatus,
} from '../lib/feedback';

const muted = 'text-neutral-600 dark:text-neutral-400';
const when = (iso: string) => new Date(iso).toLocaleString();

function Chip({ status }: { status: FeedbackStatus }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-medium ${STATUS_CHIP[status]}`}>{STATUS_LABEL[status]}</span>;
}

function Detail({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const api = useApi();
  const [d, setD] = useState<FeedbackDetail | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
  const [status, setStatus] = useState<FeedbackStatus>('triaged');
  const [note, setNote] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const r = await api.feedbackOne(id);
      setD(r.data);
      setStatus(r.data.entry.status === 'new' ? 'triaged' : r.data.entry.status);
      setState('ok');
    } catch (e) {
      setState(e instanceof ApiError && e.status === 404 ? 'missing' : 'error');
    }
  }, [api, id]);
  useEffect(() => { void load(); }, [load]);
  // Opening an entry brings it into view (a click that changes a section elsewhere scrolls to it).
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'start' }); }, [id, state]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.feedbackAct(id, { status, ...(note.trim() ? { action_taken: note.trim() } : {}), ...(link.trim() ? { link: link.trim() } : {}) });
      setNote('');
      setLink('');
      pushToast({ text: 'Saved.' });
      await load();
      onChanged();
    } catch (err) {
      setError(msg(err, 'Could not save. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (state === 'missing') return <NotFound what="feedback" id={id} backHref={FEEDBACK_ADMIN_HREF} backLabel="Back to Feedback" />;
  if (state === 'error') return (
    <div className="grid gap-3">
      <Alert>Could not load this entry.</Alert>
      <div className="flex gap-2"><button type="button" onClick={() => void load()} className={secondary}>Try again</button><button type="button" onClick={onBack} className={secondary}>Back to list</button></div>
    </div>
  );
  if (!d) return <Skeleton label="Loading this entry" rows={4} />;
  const e = d.entry;
  const page = e.page_url && e.page_url.startsWith('/') && !e.page_url.startsWith('//') ? e.page_url : null;

  return (
    <div ref={top} className="grid min-w-0 gap-4 scroll-mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className={secondary}>← Back to list</button>
        <IdChip id={e.id} label="Feedback ID" showLabel />
        <CopyLink params={{ id: e.id }} />
      </div>
      <section aria-label="Message" className="grid gap-2 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
        <div className="flex flex-wrap items-center gap-2">
          <Chip status={e.status} />
          {e.mood && <span title={moodLabel(e.mood)} aria-label={moodLabel(e.mood)} className="text-xl">{moodFace(e.mood)}</span>}
          <span className={`text-sm ${muted}`}>{when(e.created_at)}</span>
        </div>
        <p className="whitespace-pre-wrap break-words">{e.message}</p>
        <dl className="grid gap-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt className={muted}>From</dt>
          <dd className="break-words">{e.user_name ?? 'Unknown'}{e.user_email ? ` (${e.user_email})` : ''}{e.user_roles?.length ? `, ${e.user_roles.join(', ')}` : ''}</dd>
          <dt className={muted}>May contact</dt>
          <dd>{e.contact_ok ? 'Yes' : 'No'}</dd>
          <dt className={muted}>Page</dt>
          <dd className="break-all">{page ? <Link href={page} className="underline">{e.page_url}</Link> : e.page_url ?? 'Unknown'}</dd>
        </dl>
        <details className="rounded-md bg-neutral-50 p-2 text-sm dark:bg-neutral-900">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">Session details</summary>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(e.context, null, 2)}</pre>
        </details>
      </section>

      <section aria-label="Actions" className="grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
        <h3 className="font-semibold">Action taken</h3>
        {d.actions.length === 0 && <p className={`text-sm ${muted}`}>Nothing recorded yet.</p>}
        <ul className="grid gap-2">
          {d.actions.map((a) => {
            const href = safeHref(a.link);
            return (
              <li key={a.id} className="grid gap-1 rounded-md bg-neutral-50 p-2 text-sm dark:bg-neutral-900">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip status={a.status} />
                  <span className="break-words">{a.actor_type === 'agent' ? 'Agent' : a.actor_name ?? 'Admin'}</span>
                  <span className={muted}>{when(a.created_at)}</span>
                </div>
                {a.action_taken && <p className="whitespace-pre-wrap break-words">{a.action_taken}</p>}
                {a.link && (href ? <a href={href} target="_blank" rel="noopener noreferrer" className="break-all underline">{a.link}</a> : <span className="break-all">{a.link}</span>)}
              </li>
            );
          })}
        </ul>
        <form onSubmit={save} className="grid gap-2">
          <label className="grid gap-1 text-sm font-medium">Status
            <select value={status} onChange={(ev) => setStatus(ev.target.value as FeedbackStatus)} className={`${input} w-full sm:w-56`}>
              {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">What was done (optional)
            <textarea value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={NOTE_MAX} rows={3} className={`${input} w-full min-w-0 p-2 font-normal`} />
          </label>
          <label className="grid gap-1 text-sm font-medium">Link, for example a pull request (optional)
            <input type="url" inputMode="url" value={link} onChange={(ev) => setLink(ev.target.value)} placeholder="https://" className={`${input} w-full min-w-0 font-normal`} />
          </label>
          {error && <Alert>{error}</Alert>}
          <div><BusyButton type="submit" busy={busy} busyLabel="Saving…">Save</BusyButton></div>
        </form>
      </section>
    </div>
  );
}

/** Settings > Feedback: what people sent from the Send feedback box. Admin only (the API checks it too). */
export default function FeedbackAdmin() {
  const api = useApi();
  const { account } = useAuth();
  const admin = rolesOf(account).includes('admin');
  // Filter, search and the open entry live in the address, so the view can be shared and reloaded.
  const [statusParam, setStatusParam] = useQueryParam('status');
  const [qParam, setQParam] = useQueryParam('q');
  const [idParam, setIdParam, ready] = useQueryParam('id');
  const status = isStatus(statusParam) ? statusParam : '';
  const [text, setText] = useState('');
  const [rows, setRows] = useState<FeedbackRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setText(qParam ?? ''); }, [qParam]);
  useEffect(() => {
    if (text === (qParam ?? '')) return;
    const t = setTimeout(() => setQParam(text.trim() || null), 300);
    return () => clearTimeout(t);
  }, [text, qParam, setQParam]);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const p = new URLSearchParams();
      if (status) p.set('status', status);
      if (qParam) p.set('q', qParam);
      setRows((await api.feedbackList(p.toString())).data);
    } catch (e) {
      setError(msg(e, 'Could not load feedback.'));
    } finally {
      setBusy(false);
    }
  }, [api, status, qParam]);
  useEffect(() => { if (admin) void load(); }, [admin, load]);

  if (!admin) {
    return <main className={PAGE_SHELL}><h1 className="text-2xl font-semibold">Feedback</h1><p>Only admins can read feedback.</p></main>;
  }

  return (
    <main className={PAGE_SHELL}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Feedback</h1>
        <Link href="/settings/" className="min-h-11 content-center text-sm font-medium underline">← Settings</Link>
      </div>
      {ready && idParam ? (
        <Detail id={idParam} onBack={() => setIdParam(null, 'push')} onChanged={() => void load()} />
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium sm:max-w-sm">Search
              <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Words, name, page or ID" className={`${input} w-full min-w-0 font-normal`} />
            </label>
            <label className="grid gap-1 text-sm font-medium">Status
              <select value={status} onChange={(e) => setStatusParam(e.target.value || null)} className={`${input} w-full sm:w-44`}>
                <option value="">All</option>
                {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </label>
          </div>
          {error && <Alert>{error}</Alert>}
          {rows === null && !error && <Skeleton label="Loading feedback" />}
          {rows && rows.length === 0 && <p className={muted}>{status || qParam ? 'Nothing matches.' : 'No feedback yet.'}</p>}
          <ul aria-busy={busy} className="grid gap-2">
            {rows?.map((r) => (
              <li key={r.id} className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip status={r.status} />
                  {r.mood && <span aria-label={moodLabel(r.mood)} className="text-lg">{moodFace(r.mood)}</span>}
                  <span className="break-words text-sm font-medium">{r.user_name ?? 'Unknown'}</span>
                  <span className={`text-sm ${muted}`}>{when(r.created_at)}</span>
                </div>
                <p className="line-clamp-2 break-words">{r.message}</p>
                {r.page_url && <p className={`break-all text-xs ${muted}`}>{r.page_url}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <IdChip id={r.id} label="Feedback ID" />
                  <button type="button" onClick={() => setIdParam(r.id, 'push')} aria-label={`Open feedback ${r.id.slice(-8).toUpperCase()}`} className={secondary}>Open</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
