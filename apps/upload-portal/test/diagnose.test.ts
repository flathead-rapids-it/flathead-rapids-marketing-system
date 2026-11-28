import { checkClaims, decodeJwtPayload, type Claims } from '../lib/diagnose';

const TENANT = '11111111-1111-1111-1111-111111111111';
const CLIENT = 'ab22cd22-2222-4222-8222-22222222abcd'; // has letters, so uppercasing changes it
const NOW = 1_800_000_000;

const goodClaims = (): Claims => ({
  ver: '2.0',
  aud: CLIENT,
  iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  tid: TENANT,
  oid: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f',
  scp: 'access_as_user',
  roles: ['volunteer'],
  exp: NOW + 3600,
});

const run = (claims: Claims) => checkClaims(claims, { tenantId: TENANT, clientId: CLIENT }, NOW);
const failing = (claims: Claims) => run(claims).filter((c) => !c.ok).map((c) => c.id);

function makeJwt(payload: unknown): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`;
}

describe('decodeJwtPayload', () => {
  it('reads the payload', () => {
    expect(decodeJwtPayload(makeJwt({ oid: 'abc', roles: ['admin'] }))).toEqual({ oid: 'abc', roles: ['admin'] });
  });

  it('handles accented and non-Latin names', () => {
    expect(decodeJwtPayload(makeJwt({ name: 'José Müller 山田' }))).toEqual({ name: 'José Müller 山田' });
  });

  it.each(['', 'abc', 'a.b', 'a.b.c.d', 'a.!!!.c'])('returns null for %p', (v) => {
    expect(decodeJwtPayload(v)).toBeNull();
  });

  it('returns null when the payload is not an object', () => {
    expect(decodeJwtPayload(makeJwt([1, 2]))).toBeNull();
    expect(decodeJwtPayload(makeJwt('text'))).toBeNull();
    expect(decodeJwtPayload(makeJwt(null))).toBeNull();
  });
});

describe('checkClaims', () => {
  it('passes a correct token on every check', () => {
    expect(failing(goodClaims())).toEqual([]);
  });

  it('runs eight checks', () => {
    expect(run(goodClaims())).toHaveLength(8);
  });

  it('fails only the version check for a v1-style token, and the audience (api://) with it', () => {
    const v1 = { ...goodClaims(), ver: '1.0', aud: `api://${CLIENT}`, iss: `https://sts.windows.net/${TENANT}/` };
    expect(failing(v1)).toEqual(['version', 'audience', 'issuer']);
  });

  it('flags a missing role, and says how to fix it', () => {
    const noRole = { ...goodClaims(), roles: undefined };
    expect(failing(noRole)).toEqual(['roles']);
    expect(run(noRole).find((c) => c.id === 'roles')).toMatchObject({ found: '(missing)', fix: expect.stringContaining('Users and groups') });
  });

  it.each([[[]], [['intern']], [['Reader', 'guest']]])('flags roles %p as not a team role', (roles) => {
    expect(failing({ ...goodClaims(), roles })).toEqual(['roles']);
  });

  it.each(['volunteer', 'marketing_manager', 'admin'])('accepts the %s role', (role) => {
    expect(failing({ ...goodClaims(), roles: [role] })).toEqual([]);
  });

  it('flags a missing scope (admin consent not granted)', () => {
    expect(failing({ ...goodClaims(), scp: undefined })).toEqual(['scope']);
    expect(failing({ ...goodClaims(), scp: 'User.Read' })).toEqual(['scope']);
  });

  it('accepts the scope among several', () => {
    expect(failing({ ...goodClaims(), scp: 'openid profile access_as_user' })).toEqual([]);
  });

  it('flags a different tenant', () => {
    expect(failing({ ...goodClaims(), tid: '99999999-9999-9999-9999-999999999999' })).toEqual(['tenant']);
  });

  it('compares the tenant case-insensitively', () => {
    expect(failing({ ...goodClaims(), tid: TENANT.toUpperCase() })).toEqual([]);
  });

  it.each(['not-a-guid', '', undefined, 42])('flags oid %p', (oid) => {
    expect(failing({ ...goodClaims(), oid })).toEqual(['oid']);
  });

  it('flags an expired token, and one with no expiry', () => {
    expect(failing({ ...goodClaims(), exp: NOW - 1 })).toEqual(['fresh']);
    expect(failing({ ...goodClaims(), exp: undefined })).toEqual(['fresh']);
  });

  it('gives every failing check a fix', () => {
    const allBad = run({});
    expect(allBad.every((c) => !c.ok && !!c.fix)).toBe(true);
  });

  it('matches what the server enforces: the audience must be exactly the client ID', () => {
    expect(failing({ ...goodClaims(), aud: CLIENT.toUpperCase() })).toEqual(['audience']);
  });
});
