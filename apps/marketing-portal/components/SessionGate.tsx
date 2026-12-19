'use client';

import { useEffect, useRef, useState } from 'react';
import type { RenewResult } from '@frys/web-auth';
import { useAuth } from './AuthProvider';
import { REDIRECT_FLAG, redirectMarkerActive } from '../lib/session';
import { gateView, SPLASH_TEXT_MS } from '../lib/sessionGate';
import { WAIT_NOTICE_MS } from '../lib/pageError';

/**
 * Sits at the root. Until the Microsoft session is checked it draws a blank screen: no menu, no page names, no data,
 * and (because children are not rendered) no API call. No session: one redirect to Microsoft, which returns to this same
 * address with its query and hash. This is a convenience for people, not security: the API checks every call itself.
 * Once the page has been let through it stays through; a sign-in that ends later is handled by Shell's banner (drafts stay).
 */
export default function SessionGate({ children }: { children: React.ReactNode }) {
  const { enabled, ready, account, signIn, renew } = useAuth();
  const [checked, setChecked] = useState<RenewResult | null>(null);
  const [passed, setPassed] = useState(false);
  const [blocked, setBlocked] = useState(false); // read from sessionStorage after mount (the static page has none)
  const [markerRead, setMarkerRead] = useState(false);
  const redirected = useRef(false);

  useEffect(() => {
    setBlocked(redirectMarkerActive(sessionStorage.getItem(REDIRECT_FLAG), Date.now()));
    setMarkerRead(true);
  }, []);

  // Quiet check of the cached account. Never opens a hidden frame (renew uses the cache and the refresh token only).
  const accountId = account?.homeAccountId;
  useEffect(() => {
    if (!ready || !accountId) return;
    let live = true;
    setChecked(null);
    void renew().then((r) => live && setChecked(r)).catch(() => live && setChecked({ ok: false, reason: 'network' }));
    return () => {
      live = false;
    };
  }, [ready, accountId, renew]);

  const view = passed ? 'pass' : markerRead ? gateView({ enabled, ready, hasAccount: !!account, checked, redirectBlocked: blocked }) : 'wait';

  useEffect(() => {
    if (view === 'pass' && !passed) {
      setPassed(true);
      if (enabled) sessionStorage.removeItem(REDIRECT_FLAG); // signed in fine: a later expiry may redirect once again
    }
  }, [view, passed, enabled]);

  useEffect(() => {
    if (view !== 'redirect' || redirected.current) return;
    redirected.current = true;
    sessionStorage.setItem(REDIRECT_FLAG, String(Date.now()));
    signIn(); // returns to window.location.href: path, query and hash
    // If nothing left the page (MSAL did not start), show the button instead of a blank screen for ever.
    const t = setTimeout(() => setBlocked(true), 8000);
    return () => clearTimeout(t);
  }, [view, signIn]);

  if (view === 'pass') return <>{children}</>;
  if (view === 'button') return <SignInScreen onSignIn={signIn} onRetry={checked && !checked.ok && checked.reason !== 'interaction' ? () => { setChecked(null); void renew(true, true).then(setChecked); } : null} />;
  return <Splash />;
}

/** Blank. "Signing you in..." after about 1 s, a spinner after 3 s. */
function Splash() {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    const a = setTimeout(() => setStage(1), SPLASH_TEXT_MS);
    const b = setTimeout(() => setStage(2), WAIT_NOTICE_MS);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, []);
  return (
    <main aria-busy="true" className="flex min-h-dvh items-center justify-center p-6 text-center">
      {stage >= 1 && (
        <p role="status" className="flex items-center gap-3 text-neutral-600 dark:text-neutral-400">
          {stage >= 2 && <span aria-hidden className="inline-block size-5 motion-safe:animate-spin rounded-full border-2 border-neutral-300 border-t-brand" />}
          Signing you in…
        </p>
      )}
    </main>
  );
}

function SignInScreen({ onSignIn, onRetry }: { onSignIn: () => void; onRetry: (() => void) | null }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-2xl font-semibold">Flathead Rapids Marketing</h1>
      <p className="text-neutral-600 dark:text-neutral-400">
        {onRetry ? 'Could not reach Microsoft to check your sign-in.' : 'For the marketing team. Sign in with your club Microsoft account.'}
      </p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="min-h-12 rounded-lg bg-brand px-6 font-semibold text-white">
          Try again
        </button>
      )}
      <button type="button" onClick={onSignIn} className={`min-h-12 rounded-lg px-6 font-semibold ${onRetry ? 'text-brand underline dark:text-sky-400' : 'bg-brand text-white'}`}>
        Sign in with Microsoft
      </button>
    </main>
  );
}
