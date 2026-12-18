'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountInfo, IPublicClientApplication } from '@azure/msal-browser';
import { buildMsalConfig, type PortalAuthConfig } from './config';

// msal-browser CacheLookupPolicy values, written as numbers so the library stays lazily loaded (anonymous visitors never download it).
const POLICY_CACHE_THEN_REFRESH_TOKEN = 2; // AccessTokenAndRefreshToken: never opens an iframe
const POLICY_REFRESH_TOKEN = 3; // RefreshToken: skips the cached access token, never opens an iframe
import { createRenewer, renewToken, type RenewResult } from './renew';

type AuthState = {
  /** False when no Entra settings are present: the portal is anonymous only. */
  enabled: boolean;
  /** False until MSAL has started and finished any sign-in redirect. */
  ready: boolean;
  account: AccountInfo | null;
  signIn: () => void;
  signOut: () => void;
  /** A fresh access token for the API, or undefined when not signed in or it cannot be renewed quietly. */
  getToken: (forceRefresh?: boolean) => Promise<string | undefined>;
  /** Like getToken, but says why there is no token: 'interaction' (sign in again) or 'transient' (network glitch, try later). */
  /** manual = the person pressed Try again / Sign in: clears the kill switch so one more attempt runs. */
  renew: (forceRefresh?: boolean, manual?: boolean) => Promise<RenewResult>;
};

const AuthContext = createContext<AuthState>({
  enabled: false,
  ready: true,
  account: null,
  signIn: () => {},
  signOut: () => {},
  getToken: async () => undefined,
  renew: async () => ({ ok: false, reason: 'interaction' }),
});

export const useAuth = () => useContext(AuthContext);

/**
 * Signs people in with Microsoft. Each portal passes its own config, because
 * Next.js only inlines NEXT_PUBLIC_ variables written out in full in the app itself.
 * config = null means the portal runs signed-out only.
 */
export default function AuthProvider({
  config,
  children,
}: {
  config: PortalAuthConfig | null;
  children: React.ReactNode;
}) {
  const msalRef = useRef<IPublicClientApplication | null>(null);
  const [ready, setReady] = useState(!config);
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [framed, setFramed] = useState(false);

  useEffect(() => {
    if (!config) return;
    // Inside an iframe (MSAL's hidden sign-in frame, or anyone embedding the portal) nothing may start: no MSAL, no renewal,
    // no page calls. A copy of the portal that renewed from inside that frame opened another frame, again and again.
    if (window.self !== window.top) {
      setFramed(true);
      return;
    }
    let cancelled = false;

    (async () => {
      // Loaded here, not at the top, so anonymous visitors never download it.
      const { PublicClientApplication } = await import('@azure/msal-browser');
      const app = new PublicClientApplication(buildMsalConfig(config, window.location.origin));
      await app.initialize();
      // Finishes a sign-in that just came back from Microsoft's page.
      const result = await app.handleRedirectPromise().catch(() => null);
      const active = result?.account ?? app.getActiveAccount() ?? app.getAllAccounts()[0] ?? null;
      if (active) app.setActiveAccount(active);
      if (cancelled) return;
      msalRef.current = app;
      setAccount(active);
      setReady(true);
    })().catch(() => !cancelled && setReady(true)); // if MSAL fails to start, stay anonymous

    return () => {
      cancelled = true;
    };
  }, [config]);

  const signIn = useCallback(() => {
    if (!config || !msalRef.current) return;
    void msalRef.current.loginRedirect({
      scopes: [config.apiScope],
      redirectStartPage: window.location.href,
      // Skips the account picker, so a still-valid Microsoft session comes straight back.
      loginHint: account?.username,
    });
  }, [config, account]);

  const signOut = useCallback(() => {
    if (!msalRef.current || !account) return;
    void msalRef.current.logoutRedirect({ account, postLogoutRedirectUri: window.location.origin });
  }, [account]);

  // One renewal at a time per kind, so many page calls at once make one request to Microsoft.
  // The renewer keeps one request at a time, a quiet minute after "sign in again", and a kill switch after repeated failures.
  const renewer = useMemo(
    () =>
      createRenewer((force) => {
        const app = msalRef.current;
        if (!config || !app || !account) return Promise.resolve<RenewResult>({ ok: false, reason: 'interaction' });
        // Never the hidden iframe: it loads this whole portal inside itself, and that copy renews again, nesting without end.
        // AccessTokenAndRefreshToken uses the cache, then the refresh token, and fails at once when only a sign-in page can help.
        // RefreshToken (forced) skips the cached access token but also never opens an iframe.
        return renewToken(async (): Promise<string> => {
          const cacheLookupPolicy = force ? POLICY_REFRESH_TOKEN : POLICY_CACHE_THEN_REFRESH_TOKEN;
          return (await app.acquireTokenSilent({ scopes: [config.apiScope], account, cacheLookupPolicy })).accessToken;
        });
      }),
    [config, account],
  );
  const renew = useCallback((forceRefresh = false, manual = false) => renewer.renew(forceRefresh, manual), [renewer]);

  // Never redirects here: the page may be mid-task (an upload would lose its files). The page decides whether to call signIn.
  const getToken = useCallback(async (forceRefresh?: boolean) => {
    const r = await renew(forceRefresh);
    return r.ok ? r.token : undefined;
  }, [renew]);

  const value = useMemo<AuthState>(
    () => ({ enabled: !!config, ready, account, signIn, signOut, getToken, renew }),
    [config, ready, account, signIn, signOut, getToken, renew]
  );

  if (framed) return null;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
