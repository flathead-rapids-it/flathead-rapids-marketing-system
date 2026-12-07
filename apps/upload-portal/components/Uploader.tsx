'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { displayName } from '../lib/auth';
import { clearIdentity, type Identity } from '../lib/identity';
import IdentityGate from './IdentityGate';
import FileRow from './FileRow';
import OverallProgress from './OverallProgress';
import Summary from './Summary';
import { useAuth } from './AuthProvider';
import { useUploads } from './useUploads';
import { useWakeLock } from './useWakeLock';

const PAGE = 50; // rows drawn at a time; "Show more" adds another page

export default function Uploader() {
  const [dragging, setDragging] = useState(false);
  const [event, setEvent] = useState('');
  const [note, setNote] = useState('');
  const [pages, setPages] = useState(1);
  const { account } = useAuth();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [ready, setReady] = useState(false);
  const [gateKey, setGateKey] = useState(0);
  const onGate = useCallback((id: Identity | null, ok: boolean) => {
    setIdentity(id);
    setReady(ok);
  }, []);
  // The server turned the saved proof down: forget it and show the form again.
  const onRejected = useCallback(() => {
    clearIdentity({ local: window.localStorage, session: window.sessionStorage });
    setGateKey((k) => k + 1);
  }, []);
  const { items, stats, busy, sessionMode, add, retry, retryAll, dismiss, reset } = useUploads({ event, note, identity, onRejected });

  useWakeLock(busy);

  // Warn before leaving while files are still going up.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  // Show the files in motion, then the latest finished ones a page at a time. The rest are counted, not drawn.
  const { visible, waiting, hidden } = useMemo(() => {
    const active = items.filter((i) => i.status === 'uploading' || i.status === 'finishing');
    const queued = items.filter((i) => i.status === 'queued');
    const finished = items.filter((i) => i.status === 'done' || i.status === 'error' || i.status === 'skipped').reverse();
    return {
      visible: [...active, ...finished.slice(0, PAGE * pages)],
      waiting: queued.length,
      hidden: Math.max(0, finished.length - PAGE * pages),
    };
  }, [items, pages]);

  return (
    <div
      className="flex flex-col gap-6"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        add(e.dataTransfer.files);
      }}
    >
      {account ? null : <IdentityGate key={gateKey} onChange={onGate} />}

      {items.length > 0 && <OverallProgress stats={stats} busy={busy} />}

      {busy && (
        <p role="note" className="rounded-xl bg-amber-100 px-4 py-3 text-sm font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Keep this page open and your screen on until it says Done.
        </p>
      )}

      {(ready || account) && (
      <div
        className={`rounded-2xl border-2 border-dashed p-4 transition-colors motion-reduce:transition-none md:p-10 ${
          dragging ? 'border-brand bg-brand/10' : 'border-neutral-300 dark:border-neutral-700'
        }`}
      >
        <div className="flex flex-col gap-3 md:mx-auto md:max-w-md">
          {/* capture opens the camera directly on phones; desktops ignore it and show a file picker */}
          <label className="flex min-h-14 cursor-pointer items-center justify-center rounded-xl bg-brand px-6 text-lg font-semibold text-white active:opacity-80 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand">
            Take a photo or video
            <input
              type="file"
              accept="image/*,video/*"
              capture="environment"
              className="sr-only"
              onChange={(e) => {
                add(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          <label className="flex min-h-14 cursor-pointer items-center justify-center rounded-xl border-2 border-brand px-6 text-lg font-semibold text-brand active:opacity-80 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand">
            Choose from library
            <input
              type="file"
              accept="image/*,video/*,.heic,.heif"
              multiple
              className="sr-only"
              onChange={(e) => {
                add(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          <p className="hidden text-center text-sm text-neutral-500 md:block">or drag photos and videos here</p>
        </div>
      </div>
      )}

      <details className="rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800">
        <summary className="min-h-12 cursor-pointer py-2 text-base font-medium">Add details (optional)</summary>
        <div className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Game or event
            <input
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              maxLength={200}
              placeholder="U12 Rapids vs. Whitefish"
              className="min-h-12 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Note
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
              placeholder="Who is in the photo, anything we should know"
              className="min-h-12 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700"
            />
          </label>
          <p className="text-xs text-neutral-500">Details apply to the files you send next.</p>
        </div>
      </details>

      {sessionMode === 'team' && (
        <p role="status" className="rounded-xl bg-brand/10 px-4 py-3 text-sm">
          Sending as <strong>{displayName(account)}</strong>. Your files go straight to the team library.
        </p>
      )}
      {sessionMode === 'screened' && (
        <p role="status" className="rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          You are signed in, but your account does not have an upload role yet. Your files are screened like everyone
          else&apos;s. Ask an admin to add you to the team.
        </p>
      )}

      {!busy && items.length > 0 && <Summary items={items} stats={stats} onRetryAll={retryAll} onRetry={retry} onReset={reset} />}

      {items.length > 0 && (
        <>
          <ul className="flex flex-col gap-3">
            {visible.map((it) => (
              <FileRow key={it.id} item={it} onRetry={retry} onDismiss={dismiss} />
            ))}
          </ul>
          {(waiting > 0 || hidden > 0) && (
            <p className="text-center text-sm text-neutral-500">
              {waiting > 0 && `${waiting} waiting`}
              {waiting > 0 && hidden > 0 && ' · '}
              {hidden > 0 && `${hidden} more not shown`}
            </p>
          )}
          {hidden > 0 && (
            <button type="button" onClick={() => setPages((p) => p + 1)} className="min-h-12 rounded-xl border-2 border-brand px-5 text-base font-semibold text-brand">
              Show more
            </button>
          )}
        </>
      )}
    </div>
  );
}
