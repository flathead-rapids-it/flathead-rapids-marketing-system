'use client';

import { useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import { BusyButton, secondary, msg } from './ui';
import { useOverlayKeys } from './useOverlayKeys';
import { useKeyboardInset } from './useKeyboardInset';
import { useScrollLock } from './useScrollLock';
import { snapshot } from '../lib/feedbackLog';
import { MESSAGE_MAX, MOODS, buildBody, clearDraft, getDraft, setDraft, type Mood } from '../lib/feedback';

/**
 * The Send feedback box. Phone: a sheet at the bottom that rises above the keyboard. Desktop: a small card at the bottom left.
 * Short: a text box, an optional face, "you may contact me" (off by default). Spinner on Send, a clear success line,
 * and the draft is kept when closing or when the send fails.
 */
export default function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const [message, setMessage] = useState(getDraft().message);
  const [mood, setMood] = useState<Mood | null>(getDraft().mood);
  const [contactOk, setContactOk] = useState(getDraft().contactOk);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useScrollLock(true);
  useKeyboardInset();
  useOverlayKeys(box, onClose);
  useEffect(() => {
    const t = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(t);
  }, []);

  const change = (d: { message?: string; mood?: Mood | null; contactOk?: boolean }) => {
    setDraft(d);
    if (d.message !== undefined) setMessage(d.message);
    if (d.mood !== undefined) setMood(d.mood);
    if (d.contactOk !== undefined) setContactOk(d.contactOk);
  };

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !message.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.sendFeedback(buildBody({ message, mood, contactOk }, snapshot()));
      clearDraft();
      setMessage('');
      setMood(null);
      setContactOk(false);
      setDone(true);
    } catch (err) {
      // The text stays in the box and in memory, so it can be sent again.
      setError(msg(err, 'Could not send. Your words are still here. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/30 md:items-end md:justify-start md:bg-transparent md:p-4" data-feedback-ui onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        onClick={(e) => e.stopPropagation()}
        style={{ marginBottom: 'var(--bar-bottom, 0px)' }}
        className="grid max-h-[85dvh] w-full min-w-0 max-w-full gap-3 overflow-y-auto rounded-t-2xl border border-neutral-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl md:w-96 md:rounded-2xl dark:border-neutral-700 dark:bg-neutral-950"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="feedback-title" className="min-w-0 break-words text-base font-semibold">Send feedback</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-lg">
            <span aria-hidden>×</span>
          </button>
        </div>

        {done ? (
          <div className="grid gap-3">
            <p role="status" className="break-words rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">Thanks. Your feedback was sent.</p>
            <button type="button" onClick={onClose} className={secondary}>Close</button>
          </div>
        ) : (
          <form onSubmit={send} className="grid min-w-0 gap-3">
            <label className="grid gap-1 text-sm font-medium">
              How is it going? What would make it better?
              <textarea
                ref={field}
                value={message}
                onChange={(e) => change({ message: e.target.value })}
                maxLength={MESSAGE_MAX}
                rows={4}
                required
                className="min-h-24 w-full min-w-0 resize-y rounded-md border border-neutral-300 p-2 text-base font-normal dark:border-neutral-700 dark:bg-neutral-900"
              />
            </label>
            <div role="group" aria-label="How was it? (optional)" className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-neutral-600 dark:text-neutral-400">Mood (optional)</span>
              {MOODS.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  aria-pressed={mood === m.value}
                  aria-label={m.label}
                  onClick={() => change({ mood: mood === m.value ? null : m.value })}
                  className={`inline-flex size-11 items-center justify-center rounded-lg border text-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${mood === m.value ? 'border-brand bg-brand/10' : 'border-neutral-300 dark:border-neutral-700'}`}
                >
                  <span aria-hidden>{m.face}</span>
                </button>
              ))}
            </div>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" checked={contactOk} onChange={(e) => change({ contactOk: e.target.checked })} className="size-5 shrink-0" />
              <span className="min-w-0 break-words">You can contact me about this</span>
            </label>
            {error && <p role="alert" className="break-words rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <BusyButton type="submit" busy={busy} busyLabel="Sending…" disabled={!message.trim()}>Send</BusyButton>
              <button type="button" onClick={onClose} className={secondary}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
