'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { displayName } from '../lib/auth';
import { clearIdentity, type Identity } from '../lib/identity';
import IdentityGate from './IdentityGate';
import FileRow from './FileRow';
import OverallProgress from './OverallProgress';
import Summary from './Summary';
import QualityTips from './QualityTips';
import { useAuth } from './AuthProvider';
import { useUploads } from './useUploads';
import { useWakeLock } from './useWakeLock';

const PAGE = 50; // rows drawn at a time; "Show more" adds another page

export default function Uploader({ intro }: { intro?: ReactNode }) {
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
  const { items, stats, busy, sessionMode, welcomeBack, lostFiles, dismissLost, add, retry, retryAll, dismiss, reset } = useUploads({ event, note, identity, onRejected });
  const enabled = ready || !!account;
  const started = items.length > 0; // once files exist the page is a status screen: no intro, no extra fields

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
        if (enabled) add(e.dataTransfer.files);
      }}
    >
      {!started && intro}

      {account ? null : <IdentityGate key={gateKey} onChange={onGate} />}

      {welcomeBack && (
        <p role="status" className="rounded-xl bg-brand/10 px-4 py-3 text-sm">
          Welcome back, resuming.
        </p>
      )}
      {lostFiles.length > 0 && items.length === 0 && (
        <div role="status" className="flex flex-col gap-2 rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <p>
            {lostFiles.length === 1 ? '1 file was' : `${lostFiles.length} files were`} not sent. Pick {lostFiles.length === 1 ? 'it' : 'them'} again.
          </p>
          <ul className="list-disc pl-5">
            {lostFiles.slice(0, 5).map((f, i) => (
              <li key={i} className="break-all">{f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)</li>
            ))}
          </ul>
          {lostFiles.length > 5 && <p>and {lostFiles.length - 5} more</p>}
          <button type="button" onClick={dismissLost} className="min-h-12 self-start rounded-lg border border-current px-4 font-semibold">
            Got it
          </button>
        </div>
      )}
      {items.length > 0 && <OverallProgress stats={stats} busy={busy} />}

      {!started && <QualityTips />}

      <div
        className={`rounded-2xl border-2 border-dashed transition-colors motion-reduce:transition-none ${started ? 'p-2' : 'p-4 md:p-10'} ${
          dragging && enabled ? 'border-brand bg-brand/10' : 'border-neutral-300 dark:border-neutral-700'
        }`}
      >
        <div className={`${started ? 'grid grid-cols-3 gap-2' : 'flex flex-col gap-3'} md:mx-auto md:max-w-md`}>
          {/* Library first: it sends the saved original. capture opens the camera directly on phones; desktops ignore it and show a file picker */}
          <Pick label={started ? 'Library' : 'Choose from library'} enabled={enabled} compact={started} accept="image/*,video/*,.heic,.heif" multiple onFiles={add} primary />
          <Pick label={started ? 'Quick shot' : 'Quick camera shot'} enabled={enabled} compact={started} accept="image/*" capture onFiles={add} />
          <Pick label={'Quick video'} enabled={enabled} compact={started} accept="video/*" capture onFiles={add} />
        </div>
        {!enabled && <p className="mt-3 text-center text-sm text-neutral-600 dark:text-neutral-400">Verify your email first, then pick your photos.</p>}
        {!started && <p className="mt-3 hidden text-center text-sm text-neutral-600 dark:text-neutral-400 md:block">or drag photos and videos here</p>}
      </div>

      {!started && (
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
          <p className="text-xs text-neutral-600 dark:text-neutral-400">Details apply to the files you send next.</p>
        </div>
      </details>
      )}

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
            <p className="text-center text-sm text-neutral-600 dark:text-neutral-400">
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

const pickBase =
  'flex cursor-pointer items-center justify-center rounded-xl text-center font-semibold active:opacity-80 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand';

function Pick(p: {
  label: string;
  enabled: boolean;
  compact: boolean;
  accept: string;
  capture?: boolean;
  multiple?: boolean;
  primary?: boolean;
  onFiles: (f: FileList | null) => void;
}) {
  const look = p.primary || p.compact ? 'bg-brand text-white' : 'border-2 border-brand text-brand';
  const size = p.compact ? 'min-h-12 px-2 text-sm' : 'min-h-14 px-6 text-lg';
  return (
    <label className={`${pickBase} ${look} ${size} ${p.enabled ? '' : 'cursor-not-allowed opacity-50'}`}>
      {p.label}
      <input
        type="file"
        accept={p.accept}
        {...(p.capture ? { capture: 'environment' as const } : {})}
        multiple={p.multiple}
        disabled={!p.enabled}
        className="sr-only"
        onChange={(e) => {
          p.onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </label>
  );
}
