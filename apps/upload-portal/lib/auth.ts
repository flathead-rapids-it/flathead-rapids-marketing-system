// Pure helpers for Microsoft sign-in. The MSAL library itself is loaded only in
// the browser, inside AuthProvider, so this file stays easy to test.

export type PortalAuthConfig = {
  tenantId: string;
  clientId: string;
  /** Scope that makes Entra issue a token our API accepts. */
  apiScope: string;
};

type Env = Record<string, string | undefined>;

/**
 * Sign-in is optional. If the tenant or client ID is not set, the portal runs
 * in anonymous mode and shows no sign-in controls.
 */
export function readAuthConfig(env: Env): PortalAuthConfig | null {
  const tenantId = env.NEXT_PUBLIC_ENTRA_TENANT_ID?.trim();
  const clientId = env.NEXT_PUBLIC_ENTRA_CLIENT_ID?.trim();
  if (!tenantId || !clientId) return null;
  const apiScope = env.NEXT_PUBLIC_ENTRA_API_SCOPE?.trim() || `api://${clientId}/access_as_user`;
  return { tenantId, clientId, apiScope };
}

/** MSAL settings. Redirect sign-in (not pop-up) because pop-ups are unreliable on phones. */
export function buildMsalConfig(config: PortalAuthConfig, origin: string) {
  return {
    auth: {
      clientId: config.clientId,
      authority: `https://login.microsoftonline.com/${config.tenantId}`,
      redirectUri: origin,
      postLogoutRedirectUri: origin,
      navigateToLoginRequestUrl: true, // come back to the page the person was on
    },
    // localStorage keeps people signed in after they close the browser.
    cache: { cacheLocation: 'localStorage' as const },
  };
}

/** The name to show for a signed-in person, or a fallback. */
export function displayName(account: { name?: string; username?: string } | null | undefined): string {
  const full = account?.name?.trim() || account?.username?.trim() || '';
  return full || 'team member';
}
