'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, createSession } from '../lib/api';
import { checkClaims, decodeJwtPayload, type Check, type Claims } from '../lib/diagnose';
import { displayName } from '../lib/auth';
import { portalAuthConfig, useAuth } from './AuthProvider';

type ApiResult = { kind: 'team' | 'anonymous' } | { kind: 'error'; message: string };

const SHOWN_CLAIMS = ['ver', 'aud', 'iss', 'tid', 'oid', 'scp', 'roles', 'exp'];

/** Dev-only. Shows what the browser's sign-in contains and whether our servers would accept it. */
export default function DebugPanel() {
  const { enabled, ready, account, signIn, signOut, getToken } = useAuth();
  const [claims, setClaims] = useState<Claims | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [api, setApi] = useState<ApiResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    const config = portalAuthConfig;
    if (!config) return;
    const jwt = await getToken();
    if (!jwt) {
      setClaims(null);
      setChecks([]);
      setProblem('Signed in, but no access token could be issued. Usually admin consent has not been granted yet.');
      return;
    }
    const decoded = decodeJwtPayload(jwt);
    if (!decoded) {
      setProblem('Received a token that could not be read.');
      return;
    }
    setClaims(decoded);
    setChecks(checkClaims(decoded, { tenantId: config.tenantId, clientId: config.clientId }, Math.floor(Date.now() / 1000)));
  }, [getToken]);

  useEffect(() => {
    if (ready && account) void load();
  }, [ready, account, load]);

  const askApi = async () => {
    setBusy(true);
    setApi(null);
    try {
      const jwt = await getToken();
      const session = await createSession({ source: 'debug-page' }, jwt);
      setApi({ kind: session.user_id ? 'team' : 'anonymous' });
    } catch (e) {
      setApi({ kind: 'error', message: e instanceof ApiError ? e.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return (
      <p className="rounded-xl bg-amber-100 p-4 text-amber-900">
        Sign-in is off. Set NEXT_PUBLIC_ENTRA_TENANT_ID and NEXT_PUBLIC_ENTRA_CLIENT_ID in <code>.env.local</code>, then restart{' '}
        <code>npm run dev</code>.
      </p>
    );
  }
  if (!ready) return <p>Starting sign-in…</p>;

  const allPass = checks.length > 0 && checks.every((c) => c.ok);

  return (
    <div className="flex flex-col gap-6">
      {!account ? (
        <button type="button" onClick={signIn} className="min-h-14 rounded-xl bg-brand px-6 text-lg font-semibold text-white">
          Sign in with Microsoft
        </button>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p>
            Signed in as <strong>{displayName(account)}</strong>
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void load()} className="min-h-12 rounded-lg border border-brand px-3 text-brand">
              Re-check
            </button>
            <button type="button" onClick={signOut} className="min-h-12 rounded-lg px-3 text-neutral-500 underline">
              Sign out
            </button>
          </div>
        </div>
      )}

      {problem && <p className="rounded-xl bg-red-100 p-4 text-red-900">{problem}</p>}

      {checks.length > 0 && (
        <>
          <p className={`rounded-xl p-4 font-semibold ${allPass ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`}>
            {allPass ? '✓ Your Entra setup is correct. Our servers will accept this sign-in.' : '✗ Something needs fixing. See below.'}
          </p>

          <ul className="flex flex-col gap-3">
            {checks.map((c) => (
              <li key={c.id} className="rounded-xl border border-neutral-300 p-4 dark:border-neutral-700">
                <p className="font-medium">
                  <span aria-hidden>{c.ok ? '✓' : '✗'}</span> <span className="sr-only">{c.ok ? 'Pass:' : 'Fail:'}</span> {c.label}
                </p>
                <p className="mt-1 break-all text-sm text-neutral-600 dark:text-neutral-400">Found: {c.found}</p>
                {!c.ok && c.fix && <p className="mt-2 text-sm font-medium">Fix: {c.fix}</p>}
              </li>
            ))}
          </ul>

          <div className="flex flex-col gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void askApi()}
              className="min-h-14 rounded-xl border-2 border-brand px-6 text-lg font-semibold text-brand disabled:opacity-50"
            >
              {busy ? 'Asking…' : 'Ask the ingest API'}
            </button>
            <p className="text-sm text-neutral-500">
              Needs the ingest service running at NEXT_PUBLIC_INGEST_URL with a database. It creates one empty upload session.
            </p>
            {api?.kind === 'team' && (
              <p className="rounded-xl bg-green-100 p-4 text-green-900">✓ The server accepted you as a team member. Your uploads would skip screening.</p>
            )}
            {api?.kind === 'anonymous' && (
              <p className="rounded-xl bg-amber-100 p-4 text-amber-900">
                The server treated you as anonymous. It rejected the sign-in or found no team role. Compare with the checks above.
              </p>
            )}
            {api?.kind === 'error' && <p className="rounded-xl bg-red-100 p-4 text-red-900">Request failed: {api.message}</p>}
          </div>
        </>
      )}

      {claims && (
        <details className="rounded-xl border border-neutral-300 p-4 dark:border-neutral-700">
          <summary className="cursor-pointer font-medium">Raw claims (the token itself is never shown)</summary>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {SHOWN_CLAIMS.map((k) => (
              <div key={k} className="contents">
                <dt className="font-mono text-neutral-500">{k}</dt>
                <dd className="break-all font-mono">{claims[k] === undefined ? '(missing)' : JSON.stringify(claims[k])}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
