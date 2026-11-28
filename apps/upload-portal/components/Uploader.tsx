'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, completeUpload, createSession, putToStorage, requestUpload } from '../lib/api';
import { MAX_FILES_PER_SESSION, checkFile, formatBytes } from '../lib/files';
import { displayName } from '../lib/auth';
import { useAuth } from './AuthProvider';

type Status = 'queued' | 'uploading' | 'finishing' | 'done' | 'error';

type Item = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  status: Status;
  progress: number; // 0..1
  error?: string;
  retryable?: boolean;
  previewUrl?: string;
};

// Browsers cannot draw HEIC, and very large previews waste memory on a phone.
const PREVIEWABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

export default function Uploader() {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const [event, setEvent] = useState('');
  const [note, setNote] = useState('');
  // 'team': files skip screening. 'screened': signed in, but the account has no upload role.
  const [sessionMode, setSessionMode] = useState<'team' | 'screened' | null>(null);
  const { account, getToken } = useAuth();

  const filesRef = useRef(new Map<string, File>());
  const queueRef = useRef<string[]>([]);
  const runningRef = useRef(false);
  const sessionRef = useRef<{ id: string; files: number } | null>(null);
  const detailsRef = useRef({ event: '', note: '' });
  const previewUrlsRef = useRef<string[]>([]);
  const getTokenRef = useRef(getToken);

  detailsRef.current = { event, note };
  getTokenRef.current = getToken;

  const patch = useCallback((id: string, changes: Partial<Item>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...changes } : it)));
  }, []);

  const ensureSession = useCallback(async () => {
    if (sessionRef.current && sessionRef.current.files < MAX_FILES_PER_SESSION) return sessionRef.current;
    const metadata: Record<string, string> = {};
    if (detailsRef.current.event.trim()) metadata.event = detailsRef.current.event.trim();
    if (detailsRef.current.note.trim()) metadata.note = detailsRef.current.note.trim();
    const token = await getTokenRef.current();
    const created = await createSession(metadata, token);
    sessionRef.current = { id: created.id, files: 0 };
    setSessionMode(created.user_id ? 'team' : token ? 'screened' : null);
    return sessionRef.current;
  }, []);

  const uploadOne = useCallback(
    async (id: string) => {
      const file = filesRef.current.get(id);
      if (!file) return;

      try {
        patch(id, { status: 'uploading', progress: 0, error: undefined });

        // An expired or full session is replaced once, transparently.
        let signed;
        let session;
        for (let attempt = 0; ; attempt++) {
          session = await ensureSession();
          const check = checkFile(file.name, file.type, file.size);
          if (!check.ok) throw new ApiError(check.message, 400);
          try {
            signed = await requestUpload(
              session.id,
              { name: file.name, mime_type: check.mimeType, size_bytes: file.size },
              await getTokenRef.current()
            );
            break;
          } catch (e) {
            // Also replace the session if it belonged to a sign-in that has since ended (401, 403).
            const replaceable = e instanceof ApiError && [401, 403, 410, 429].includes(e.status);
            if (!replaceable || attempt > 0) throw e;
            sessionRef.current = null;
          }
        }
        session.files += 1;

        await putToStorage(signed, file, (fraction) => patch(id, { progress: fraction }));
        patch(id, { status: 'finishing', progress: 1 });
        await completeUpload(session.id, signed.file_id, await getTokenRef.current());
        patch(id, { status: 'done' });
      } catch (e) {
        const message = e instanceof ApiError ? e.message : 'Something went wrong. Please try again.';
        patch(id, { status: 'error', error: message, retryable: true });
      }
    },
    [ensureSession, patch]
  );

  const drain = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    while (queueRef.current.length > 0) {
      await uploadOne(queueRef.current.shift()!);
    }
    runningRef.current = false;
  }, [uploadOne]);

  const addFiles = useCallback(
    (list: FileList | null) => {
      if (!list || list.length === 0) return;
      const added: Item[] = [];

      for (const file of Array.from(list)) {
        const id = crypto.randomUUID();
        const check = checkFile(file.name, file.type, file.size);
        if (!check.ok) {
          added.push({ id, name: file.name, size: file.size, mimeType: file.type, status: 'error', progress: 0, error: check.message });
          continue;
        }
        let previewUrl: string | undefined;
        if (PREVIEWABLE.has(check.mimeType) && file.size <= PREVIEW_MAX_BYTES) {
          previewUrl = URL.createObjectURL(file);
          previewUrlsRef.current.push(previewUrl);
        }
        filesRef.current.set(id, file);
        queueRef.current.push(id);
        added.push({ id, name: file.name, size: file.size, mimeType: check.mimeType, status: 'queued', progress: 0, previewUrl });
      }

      setItems((prev) => [...added.reverse(), ...prev]);
      void drain();
    },
    [drain]
  );

  const retry = useCallback(
    (id: string) => {
      queueRef.current.push(id);
      patch(id, { status: 'queued', error: undefined, progress: 0 });
      void drain();
    },
    [drain, patch]
  );

  const dismiss = useCallback((id: string) => {
    filesRef.current.delete(id);
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  // Free the preview images when the page closes.
  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  // Warn before leaving while files are still going up.
  const busy = items.some((it) => it.status === 'queued' || it.status === 'uploading' || it.status === 'finishing');
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const done = items.filter((it) => it.status === 'done').length;
  const sending = items.filter((it) => it.status !== 'error').length;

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
        addFiles(e.dataTransfer.files);
      }}
    >
      <div
        className={`rounded-2xl border-2 border-dashed p-4 transition-colors md:p-10 ${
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
                addFiles(e.target.files);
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
                addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          <p className="hidden text-center text-sm text-neutral-500 md:block">or drag photos and videos here</p>
        </div>
      </div>

      <details className="rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800">
        <summary className="min-h-8 cursor-pointer text-base font-medium">Add details (optional)</summary>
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

      <div aria-live="polite" className="text-center text-base font-medium">
        {sending > 0 && (done === sending ? `✓ Received, thank you! (${done} sent)` : `Sending ${done} of ${sending}…`)}
      </div>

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

      {items.length > 0 && (
        <ul className="flex flex-col gap-3">
          {items.map((it) => (
            <li key={it.id} className="flex items-center gap-3 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
              {it.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={it.previewUrl} alt="" className="size-14 shrink-0 rounded-lg object-cover" />
              ) : (
                <div aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-2xl dark:bg-neutral-800">
                  {it.mimeType.startsWith('video/') ? '🎬' : '🖼️'}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{it.name}</p>
                <p className="text-xs text-neutral-500">{formatBytes(it.size)}</p>

                {(it.status === 'uploading' || it.status === 'finishing') && (
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(it.progress * 100)}
                    aria-label={`Uploading ${it.name}`}
                    className="mt-2 h-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
                  >
                    <div className="h-full bg-brand transition-[width]" style={{ width: `${Math.round(it.progress * 100)}%` }} />
                  </div>
                )}
                {it.status === 'queued' && <p className="mt-1 text-xs text-neutral-500">Waiting…</p>}
                {it.status === 'done' && <p className="mt-1 text-sm font-medium text-green-700 dark:text-green-400">✓ Received</p>}
                {it.status === 'error' && <p className="mt-1 text-sm text-red-700 dark:text-red-400">{it.error}</p>}
              </div>

              {it.status === 'error' && (
                <div className="flex shrink-0 flex-col gap-1">
                  {it.retryable && (
                    <button type="button" onClick={() => retry(it.id)} className="min-h-12 min-w-12 rounded-lg border border-brand px-3 text-sm font-medium text-brand">
                      Retry
                    </button>
                  )}
                  <button type="button" onClick={() => dismiss(it.id)} className="min-h-12 min-w-12 rounded-lg px-3 text-sm text-neutral-500">
                    Dismiss
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
