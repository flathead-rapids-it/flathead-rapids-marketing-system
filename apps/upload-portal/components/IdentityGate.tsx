'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, checkCode, getVerifyOptions, sendCode, type VerifyOptions } from '../lib/api';
import { clearIdentity, loadIdentity, maskContact, saveIdentity, type Identity } from '../lib/identity';

const stores = () => ({ local: window.localStorage, session: window.sessionStorage });

function Spinner() {
  return <span aria-hidden className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />;
}

const input = 'min-h-12 rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700';
const primary = 'flex min-h-14 items-center justify-center gap-2 rounded-xl bg-brand px-6 text-lg font-semibold text-white active:opacity-80 disabled:opacity-60';

/**
 * Asks for a name and a verified email (or phone, when the server offers it), remembers it on
 * this device, and tells the page when uploading may start. `ready` is also true while the
 * server does not require a verified contact yet, so the old anonymous flow keeps working.
 */
export default function IdentityGate({ onChange }: { onChange: (id: Identity | null, ready: boolean) => void }) {
  const [options, setOptions] = useState<VerifyOptions | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [name, setName] = useState('');
  const [kind, setKind] = useState<'email' | 'phone'>('email');
  const [contact, setContact] = useState('');
  const [remember, setRemember] = useState(true);
  const [step, setStep] = useState<'form' | 'code'>('form');
  const [verifyId, setVerifyId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'send' | 'check' | null>(null);
  const [error, setError] = useState('');
  const [optionsFailed, setOptionsFailed] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  const loadOptions = useCallback(() => {
    setOptionsFailed(false);
    getVerifyOptions()
      .then(setOptions)
      .catch(() => setOptionsFailed(true)) // cannot tell whether a code is needed: say so instead of promising "optional"
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    const saved = loadIdentity(stores());
    setIdentity(saved);
    if (saved) setName(saved.name);
    loadOptions();
  }, [loadOptions]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (loaded) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [loaded]);

  const required = options?.required ?? false;
  const optionalNote = loaded && !required;
  useEffect(() => {
    if (loaded) onChange(identity, !!identity || (!required && !optionsFailed));
  }, [loaded, identity, required, optionsFailed, onChange]);

  // After "Send me a code" the code field takes focus, so the keyboard stays up and the autofill chip shows.
  useEffect(() => {
    if (step === 'code') codeRef.current?.focus();
  }, [step]);

  // A new error is read out and brought into view right under the field it belongs to.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [error]);

  // The form paints at once. Until the options arrive it reads as required (fail closed), and
  // uploading stays off because onChange only fires after `loaded`.
  if (loaded && optionsFailed && !identity) {
    return (
      <section className="flex flex-col gap-3 rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
        <p role="alert" className="text-base">We could not check the sign-in settings. Check your signal and try again.</p>
        <button type="button" className={primary} onClick={() => { setLoaded(false); loadOptions(); }}>
          Try again
        </button>
      </section>
    );
  }

  if (identity) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl bg-brand/10 px-4 py-3 text-sm">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          Sending as <strong>{identity.name}</strong> ({maskContact(identity.kind, identity.contact)})
        </span>
        <button
          type="button"
          className="min-h-12 shrink-0 px-2 font-medium text-brand underline"
          onClick={() => {
            clearIdentity(stores());
            setIdentity(null);
            setStep('form');
            setCode('');
          }}
        >
          Not you? Switch
        </button>
      </div>
    );
  }

  const fail = (e: unknown) => {
    setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
    codeRef.current?.select(); // wrong code: ready to type over it (no-op on the first step)
  };
  const errorBlock = error ? (
    <p
      id="gate-error"
      ref={errorRef}
      role="alert"
      className="rounded-xl bg-red-100 px-4 py-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
    >
      {error}
    </p>
  ) : null;
  const invalid = error ? { 'aria-invalid': true, 'aria-describedby': 'gate-error' } : {};

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    if (!name.trim()) return setError('Enter your name.');
    setError('');
    setBusy('send');
    try {
      const r = await sendCode(kind === 'email' ? { email: contact } : { phone: contact });
      setVerifyId(r.id);
      setCode('');
      setStep('code');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy('check');
    try {
      const v = await checkCode(verifyId, code.trim());
      const id: Identity = { name: name.trim(), kind: v.kind, contact: v.contact, token: v.token, expires_at: v.expires_at };
      saveIdentity(stores(), id, remember);
      setIdentity(id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  const word = kind === 'email' ? 'email' : 'phone number';

  return (
    <section className="flex min-h-[22rem] flex-col gap-3 rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
      <h2 className="text-lg font-semibold">{optionalNote ? 'Who is sending? (optional for now)' : 'Who is sending?'}</h2>
      {slow && (
        <p role="status" className="flex items-center gap-2 text-sm text-neutral-500">
          <Spinner /> Still checking the sign-in settings…
        </p>
      )}

      {step === 'form' ? (
        <form onSubmit={send} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="name" autoCapitalize="words" enterKeyHint="next" required className={input} {...invalid} />
          </label>

          {options?.phone && (
            <div role="group" aria-label="How to get your code" className="flex gap-2">
              {(['email', 'phone'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => {
                    setKind(k);
                    setContact('');
                    setError('');
                  }}
                  className={`min-h-12 flex-1 rounded-lg border text-base font-medium ${kind === k ? 'border-brand bg-brand/10 text-brand' : 'border-neutral-300 dark:border-neutral-700'}`}
                >
                  {k === 'email' ? 'Email' : 'Text message'}
                </button>
              ))}
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm">
            {kind === 'email' ? 'Your email' : 'Your mobile number'}
            <input
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              type={kind === 'email' ? 'email' : 'tel'}
              inputMode={kind === 'email' ? 'email' : 'tel'}
              autoComplete={kind === 'email' ? 'email' : 'tel'}
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="send"
              required
              className={input}
              {...invalid}
            />
          </label>

          <label className="flex min-h-12 items-center gap-3 text-sm">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-5" />
            Remember me on this device
          </label>

          {errorBlock}

          <button type="submit" disabled={busy !== null} className={primary}>
            {busy === 'send' ? (<><Spinner /> Sending code…</>) : 'Send me a code'}
          </button>
        </form>
      ) : (
        <form onSubmit={check} className="flex flex-col gap-3">
          <p className="text-sm">
            We sent a 6 digit code to your {word}. It works for 10 minutes.
          </p>
          <label className="flex flex-col gap-1 text-sm">
            Code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              enterKeyHint="done"
              ref={codeRef}
              required
              className={`${input} tracking-widest`}
              {...invalid}
            />
          </label>
          {errorBlock}
          <button type="submit" disabled={busy !== null || code.length !== 6} className={primary}>
            {busy === 'check' ? (<><Spinner /> Checking…</>) : 'Verify'}
          </button>
          <div className="flex gap-2 text-sm">
            <button type="button" disabled={busy !== null} onClick={() => send()} className="min-h-12 flex-1 font-medium text-brand underline disabled:opacity-60">
              {busy === 'send' ? 'Sending…' : 'Send a new code'}
            </button>
            <button type="button" onClick={() => { setStep('form'); setError(''); }} className="min-h-12 flex-1 font-medium text-brand underline">
              Change {word}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
