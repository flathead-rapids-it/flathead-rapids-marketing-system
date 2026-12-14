'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { loadView, optOut, undo, UnsubscribeError, type View } from '../../lib/unsubscribe';

type Step =
  | { kind: 'loading' }
  | { kind: 'error'; message: string; retry: boolean }
  | { kind: 'ask'; view: View }
  | { kind: 'done'; view: View; justNow: boolean }
  | { kind: 'back'; view: View };

const BTN = 'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg px-5 text-base font-semibold md:w-auto md:min-w-56';
const PRIMARY = `${BTN} bg-brand text-white disabled:opacity-60`;
const SECONDARY = `${BTN} border border-neutral-400 dark:border-neutral-600`;

function Spinner() {
  return <span aria-hidden className="size-5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />;
}

export default function UnsubscribeView() {
  const token = useSearchParams().get('t') ?? '';
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [reason, setReason] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    setStep({ kind: 'loading' });
    if (!token) return setStep({ kind: 'error', message: 'This link does not work. Please use the link in your newest email.', retry: false });
    try {
      const view = await loadView(token);
      // Opening the page never changes anything. Someone already unsubscribed sees the done screen.
      setStep(view.state === 'unsubscribed' ? { kind: 'done', view, justNow: false } : { kind: 'ask', view });
    } catch (e) {
      const err = e as UnsubscribeError;
      setStep({ kind: 'error', message: err.message, retry: err.kind === 'network' || err.kind === 'busy' || err.kind === 'other' });
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  // After each change of screen, move the reader to the new heading so a screen reader says it.
  useEffect(() => { heading.current?.focus(); }, [step.kind]);

  async function run(fn: () => Promise<View>, next: (v: View) => Step) {
    setBusy(true);
    setProblem('');
    try {
      setStep(next(await fn()));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!reason) return setProblem('Please pick one answer. "Prefer not to say" is fine.');
    void run(() => optOut(token, reason, text), (view) => ({ kind: 'done', view, justNow: true }));
  }

  const H = 'text-2xl font-bold outline-none md:text-3xl';
  const MUTED = 'text-base text-neutral-700 dark:text-neutral-300';

  if (step.kind === 'loading') return <p role="status" className="flex items-center gap-3 text-base"><Spinner /> Loading…</p>;

  if (step.kind === 'error') {
    return (
      <section className="flex flex-col gap-4">
        <h1 ref={heading} tabIndex={-1} className={H}>We could not open this page</h1>
        <p role="alert" className={MUTED}>{step.message}</p>
        {step.retry && <div><button type="button" onClick={() => void load()} className={SECONDARY}>Try again</button></div>}
      </section>
    );
  }

  if (step.kind === 'ask') {
    const reasons = step.view.reasons ?? [];
    return (
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <h1 ref={heading} tabIndex={-1} className={H}>Unsubscribe from club emails?</h1>
        <p className={MUTED}>
          We will stop club news and updates to <strong className="break-all">{step.view.address_masked}</strong>.
          Messages we must send, such as a schedule change, can still arrive.
        </p>
        <fieldset className="flex flex-col gap-2" aria-describedby={problem ? 'problem' : undefined}>
          <legend className="mb-1 text-base font-semibold">Why are you leaving? Pick one.</legend>
          {reasons.map((r) => (
            <label key={r.code} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-neutral-300 px-3 py-2 text-base has-[:checked]:border-brand has-[:checked]:bg-neutral-100 dark:border-neutral-700 dark:has-[:checked]:bg-neutral-900">
              <input type="radio" name="reason" value={r.code} checked={reason === r.code} onChange={() => { setReason(r.code); setProblem(''); }} className="size-5 shrink-0 accent-[var(--color-brand)]" />
              <span>{r.label}</span>
            </label>
          ))}
        </fieldset>
        {reason === 'other' && (
          <label className="flex flex-col gap-1 text-base">
            <span>A few words (optional)</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={200} rows={3} className="w-full rounded-lg border border-neutral-400 bg-transparent p-3 text-base dark:border-neutral-600" />
          </label>
        )}
        {problem && <p id="problem" role="alert" className="text-base font-medium text-red-700 dark:text-red-400">{problem}</p>}
        <div>
          <button type="submit" disabled={busy} aria-busy={busy} className={PRIMARY}>
            {busy && <Spinner />}
            {busy ? 'Working…' : 'Unsubscribe'}
          </button>
        </div>
      </form>
    );
  }

  if (step.kind === 'done') {
    const { view, justNow } = step;
    return (
      <section className="flex flex-col gap-4" aria-live="polite">
        <h1 ref={heading} tabIndex={-1} className={H}>{justNow ? 'You are unsubscribed' : 'This address is unsubscribed'}</h1>
        <p className={MUTED}>We will not send club news or updates to <strong className="break-all">{view.address_masked}</strong>.</p>
        {view.can_undo ? (
          <>
            <p className={MUTED}>Did this by mistake?</p>
            {problem && <p role="alert" className="text-base font-medium text-red-700 dark:text-red-400">{problem}</p>}
            <div>
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void run(() => undo(token), (v) => ({ kind: 'back', view: v }))} className={PRIMARY}>
                {busy && <Spinner />}
                {busy ? 'Working…' : 'Undo, send me emails again'}
              </button>
            </div>
          </>
        ) : (
          <p className={MUTED}>The club has turned off email to this address. To change that, please contact the club.</p>
        )}
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4" aria-live="polite">
      <h1 ref={heading} tabIndex={-1} className={H}>You will get club emails again</h1>
      <p className={MUTED}>
        {step.view.state === 'subscribed'
          ? <>We turned emails back on for <strong className="break-all">{step.view.address_masked}</strong>.</>
          : 'We could not turn emails back on for this address. Please contact the club.'}
      </p>
      {step.view.state === 'subscribed' && (
        <div>
          <button type="button" onClick={() => { setReason(''); setText(''); setProblem(''); void load(); }} className={SECONDARY}>Unsubscribe instead</button>
        </div>
      )}
    </section>
  );
}
