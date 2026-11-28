// Used by the dev-only /debug page. Reads the claims of the sign-in the browser
// holds and checks them against the rules our servers enforce
// (packages/auth-middleware and the ingest service's team roles).
// Keep these in step with the server. Nothing here is a security control.

export type Claims = Record<string, unknown>;

/** Decode the payload of a JWT without verifying it. For display only. */
export function decodeJwtPayload(jwt: string): Claims | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Claims) : null;
  } catch {
    return null;
  }
}

export type Check = {
  id: string;
  label: string;
  ok: boolean;
  /** What we found. */
  found: string;
  /** What to do when it fails. */
  fix?: string;
};

const TEAM_ROLES = ['admin', 'marketing_manager', 'volunteer'];
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const show = (v: unknown) => (v === undefined || v === null || v === '' ? '(missing)' : Array.isArray(v) ? `[${v.join(', ')}]` : String(v));

export function checkClaims(claims: Claims, expected: { tenantId: string; clientId: string }, nowSeconds: number): Check[] {
  const { tenantId, clientId } = expected;
  const roles = Array.isArray(claims.roles) ? (claims.roles as unknown[]).map(String) : [];
  const scopes = typeof claims.scp === 'string' ? claims.scp.split(' ') : [];
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;

  return [
    {
      id: 'version',
      label: 'Token version is 2.0',
      ok: claims.ver === '2.0',
      found: show(claims.ver),
      fix: 'In the app manifest, set api.requestedAccessTokenVersion to 2. Save, then sign out and sign in again.',
    },
    {
      id: 'audience',
      label: 'Audience is the app client ID',
      ok: claims.aud === clientId,
      found: show(claims.aud),
      fix: 'An audience that starts with api:// means the token is version 1. Fix the version check above. Otherwise the client ID in .env.local does not match the app.',
    },
    {
      id: 'issuer',
      label: 'Issued by your tenant (v2.0 endpoint)',
      ok: claims.iss === `https://login.microsoftonline.com/${tenantId}/v2.0`,
      found: show(claims.iss),
      fix: 'Check NEXT_PUBLIC_ENTRA_TENANT_ID in .env.local. A sts.windows.net issuer means a version 1 token.',
    },
    {
      id: 'tenant',
      label: 'Tenant ID matches',
      ok: typeof claims.tid === 'string' && claims.tid.toLowerCase() === tenantId.toLowerCase(),
      found: show(claims.tid),
      fix: 'You signed in with an account from a different tenant. Use your flatheadrapids.com account.',
    },
    {
      id: 'oid',
      label: 'Has a user object ID (oid)',
      ok: typeof claims.oid === 'string' && GUID_RE.test(claims.oid),
      found: show(claims.oid),
      fix: 'The services identify users by oid. A token without one is rejected. Sign in with a user account.',
    },
    {
      id: 'scope',
      label: 'Scope access_as_user was granted',
      ok: scopes.includes('access_as_user'),
      found: show(claims.scp),
      fix: 'In the app, open API permissions, add the app\u2019s own access_as_user permission, then click Grant admin consent.',
    },
    {
      id: 'roles',
      label: 'Has a team role (volunteer, marketing_manager or admin)',
      ok: roles.some((r) => TEAM_ROLES.includes(r)),
      found: show(claims.roles),
      fix: 'Enterprise applications, FRYS Marketing, Users and groups: assign this person a role. Then sign out and sign in again. Until then, uploads are screened like the public\u2019s.',
    },
    {
      id: 'fresh',
      label: 'Token has not expired',
      ok: exp > nowSeconds,
      found: exp ? new Date(exp * 1000).toLocaleString() : '(missing)',
      fix: 'Sign out and sign in again.',
    },
  ];
}
