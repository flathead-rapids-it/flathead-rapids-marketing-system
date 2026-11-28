'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountInfo, IPublicClientApplication } from '@azure/msal-browser';
import { buildMsalConfig, readAuthConfig, type PortalAuthConfig } from '../lib/auth';

type AuthState = {
  /** False when no Entra settings are present: the portal is anonymous only. */
  enabled: boolean;
  /** False until MSAL has started and finished any sign-in redirect. */
  ready: boolean;
  account: AccountInfo | null;
  signIn: () => void;
  signOut: () => void;
  /** A fresh access token for the API, or undefined when not signed in or it cannot be renewed quietly. */
  getToken: () => Promise<string | undefined>;
};

const AuthContext = createContext<AuthState>({
  enabled: false,
  ready: true,
  account: null,
  signIn: () => {},
  signOut: () => {},
  getToken: async () => undefined,
});

export const useAuth = () => useContext(AuthContext);

// Next.js only inlines NEXT_PUBLIC_ variables written out in full like this.
export const portalAuthConfig: PortalAuthConfig | null = readAuthConfig({
  NEXT_PUBLIC_ENTRA_TENANT_ID: process.env.NEXT_PUBLIC_ENTRA_TENANT_ID,
  NEXT_PUBLIC_ENTRA_CLIENT_ID: process.env.NEXT_PUBLIC_ENTRA_CLIENT_ID,
  NEXT_PUBLIC_ENTRA_API_SCOPE: process.env.NEXT_PUBLIC_ENTRA_API_SCOPE,
});
const config = portalAuthConfig;

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const msalRef = useRef<IPublicClientApplication | null>(null);
  const [ready, setReady] = useState(!config);
  const [account, setAccount] = useState<AccountInfo | null>(null);

  useEffect(() => {
    if (!config) return;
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
  }, []);

  const signIn = useCallback(() => {
    if (!config || !msalRef.current) return;
    void msalRef.current.loginRedirect({ scopes: [config.apiScope], redirectStartPage: window.location.href });
  }, []);

  const signOut = useCallback(() => {
    if (!msalRef.current || !account) return;
    void msalRef.current.logoutRedirect({ account, postLogoutRedirectUri: window.location.origin });
  }, [account]);

  const getToken = useCallback(async () => {
    const app = msalRef.current;
    if (!config || !app || !account) return undefined;
    try {
      return (await app.acquireTokenSilent({ scopes: [config.apiScope], account })).accessToken;
    } catch {
      // The sign-in expired. Do not redirect mid-upload (it would lose the files); the
      // person can use Sign in again, and the upload carries on as anonymous meanwhile.
      return undefined;
    }
  }, [account]);

  const value = useMemo<AuthState>(
    () => ({ enabled: !!config, ready, account, signIn, signOut, getToken }),
    [ready, account, signIn, signOut, getToken]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
