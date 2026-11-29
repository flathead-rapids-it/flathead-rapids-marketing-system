import { buildMsalConfig, displayName, hasAnyRole, readAuthConfig, rolesOf } from '../src/config';

const TENANT = '11111111-1111-1111-1111-111111111111';
const CLIENT = '22222222-2222-2222-2222-222222222222';

describe('readAuthConfig', () => {
  it('returns null when nothing is set, so the portal stays anonymous', () => {
    expect(readAuthConfig({})).toBeNull();
  });

  it('returns null when only one of tenant and client is set', () => {
    expect(readAuthConfig({ NEXT_PUBLIC_ENTRA_TENANT_ID: TENANT })).toBeNull();
    expect(readAuthConfig({ NEXT_PUBLIC_ENTRA_CLIENT_ID: CLIENT })).toBeNull();
  });

  it('treats blank values as not set', () => {
    expect(readAuthConfig({ NEXT_PUBLIC_ENTRA_TENANT_ID: '  ', NEXT_PUBLIC_ENTRA_CLIENT_ID: CLIENT })).toBeNull();
  });

  it('defaults the API scope from the client id', () => {
    expect(readAuthConfig({ NEXT_PUBLIC_ENTRA_TENANT_ID: TENANT, NEXT_PUBLIC_ENTRA_CLIENT_ID: CLIENT })).toEqual({
      tenantId: TENANT,
      clientId: CLIENT,
      apiScope: `api://${CLIENT}/access_as_user`,
    });
  });

  it('uses an explicit API scope when given, and trims whitespace', () => {
    const cfg = readAuthConfig({
      NEXT_PUBLIC_ENTRA_TENANT_ID: ` ${TENANT} `,
      NEXT_PUBLIC_ENTRA_CLIENT_ID: CLIENT,
      NEXT_PUBLIC_ENTRA_API_SCOPE: ' api://custom/upload ',
    });
    expect(cfg).toEqual({ tenantId: TENANT, clientId: CLIENT, apiScope: 'api://custom/upload' });
  });
});

describe('buildMsalConfig', () => {
  const cfg = { tenantId: TENANT, clientId: CLIENT, apiScope: 'x' };
  const msal = buildMsalConfig(cfg, 'https://upload.example.org');

  it('signs in against our own tenant only (not the multi-tenant common endpoint)', () => {
    expect(msal.auth.authority).toBe(`https://login.microsoftonline.com/${TENANT}`);
    expect(msal.auth.authority).not.toContain('common');
  });

  it('comes back to the portal origin, in and out', () => {
    expect(msal.auth.redirectUri).toBe('https://upload.example.org');
    expect(msal.auth.postLogoutRedirectUri).toBe('https://upload.example.org');
  });

  it('returns people to the page they were on', () => {
    expect(msal.auth.navigateToLoginRequestUrl).toBe(true);
  });

  it('keeps people signed in after the browser closes', () => {
    expect(msal.cache.cacheLocation).toBe('localStorage');
  });
});

describe('displayName', () => {
  it('prefers the name', () => expect(displayName({ name: 'Casey Coach', username: 'casey@x.org' })).toBe('Casey Coach'));
  it('falls back to the username', () => expect(displayName({ username: 'casey@x.org' })).toBe('casey@x.org'));
  it.each([null, undefined, {}, { name: '  ' }])('falls back to "team member" for %p', (v) => expect(displayName(v)).toBe('team member'));
});

describe('roles', () => {
  const as = (roles?: unknown) => ({ idTokenClaims: { roles } });

  it('reads roles from the ID token', () => expect(rolesOf(as(['marketing_manager']))).toEqual(['marketing_manager']));
  it.each([null, undefined, {}, as(undefined), as('admin')])('has no roles for %p', (a) => expect(rolesOf(a as any)).toEqual([]));

  it('a manager passes a manager check', () => expect(hasAnyRole(as(['marketing_manager']), ['marketing_manager'])).toBe(true));
  it('admin always passes', () => expect(hasAnyRole(as(['admin']), ['marketing_manager'])).toBe(true));
  it('a volunteer does not pass a manager check', () => expect(hasAnyRole(as(['volunteer']), ['marketing_manager'])).toBe(false));
  it('signed out does not pass', () => expect(hasAnyRole(null, ['marketing_manager'])).toBe(false));
});
