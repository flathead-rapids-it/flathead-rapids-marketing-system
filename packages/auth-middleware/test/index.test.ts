import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verifyToken, requireAuth, AuthConfig, Role } from '../src/index';

// Replace the JWKS client so no test touches the network. getSigningKey hands
// back the public half of a key pair generated below.
const mockGetSigningKey = jest.fn();
const mockJwksFactory = jest.fn();

jest.mock('jwks-rsa', () => ({
  __esModule: true,
  default: (...args: unknown[]) => {
    mockJwksFactory(...args);
    return { getSigningKey: (kid: string) => mockGetSigningKey(kid) };
  },
}));

const TENANT = '11111111-1111-1111-1111-111111111111';
const CLIENT = '22222222-2222-2222-2222-222222222222';
const config: AuthConfig = { tenantId: TENANT, clientId: CLIENT };
const ISSUER_V2 = `https://login.microsoftonline.com/${TENANT}/v2.0`;
const ISSUER_V1 = `https://sts.windows.net/${TENANT}/`;
const KID = 'test-key-1';
const OID = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

function makeKeyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

const good = makeKeyPair();
const attacker = makeKeyPair();

function sign(
  claims: Record<string, unknown> = {},
  opts: jwt.SignOptions & { key?: string } = {}
): string {
  const { key = good.privateKey, ...signOpts } = opts;
  return jwt.sign(
    { sub: 'pairwise-sub-for-this-app', oid: OID, tid: TENANT, preferred_username: 'coach@flatheadrapids.com', name: 'Casey Coach', roles: ['volunteer'], ...claims },
    key,
    { algorithm: 'RS256', keyid: KID, audience: CLIENT, issuer: ISSUER_V2, expiresIn: '1h', ...signOpts }
  );
}

beforeEach(() => {
  mockGetSigningKey.mockReset();
  mockGetSigningKey.mockResolvedValue({ getPublicKey: () => good.publicKey });
});

describe('verifyToken', () => {
  it('returns the mapped user for a valid token', async () => {
    const user = await verifyToken(sign(), config);

    expect(user).toMatchObject({
      oid: OID,
      email: 'coach@flatheadrapids.com',
      name: 'Casey Coach',
      roles: ['volunteer'],
    });
    expect(user.exp).toBeGreaterThan(user.iat);
  });

  it('returns the oid in lowercase', async () => {
    const user = await verifyToken(sign({ oid: OID.toUpperCase() }), config);
    expect(user.oid).toBe(OID);
  });

  it('identifies the user by oid, not by the per-app sub claim', async () => {
    const a = await verifyToken(sign({ sub: 'sub-seen-by-app-A' }), config);
    const b = await verifyToken(sign({ sub: 'sub-seen-by-app-B' }), config);
    expect(a.oid).toBe(b.oid);
    expect(a).not.toHaveProperty('sub');
  });

  it('accepts a token with no tid claim (the issuer check already pins the tenant)', async () => {
    await expect(verifyToken(sign({ tid: undefined }), config)).resolves.toMatchObject({ oid: OID });
  });

  it('looks up the signing key by the token kid', async () => {
    await verifyToken(sign(), config);
    expect(mockGetSigningKey).toHaveBeenCalledWith(KID);
  });

  it('accepts the v1 issuer (sts.windows.net)', async () => {
    await expect(verifyToken(sign({}, { issuer: ISSUER_V1 }), config)).resolves.toMatchObject({ oid: OID });
  });

  it('falls back to the email claim when preferred_username is absent', async () => {
    const token = sign({ preferred_username: undefined, email: 'parent@example.com' });
    await expect(verifyToken(token, config)).resolves.toMatchObject({ email: 'parent@example.com' });
  });

  it('uses empty strings and no roles when claims are missing', async () => {
    const token = sign({ preferred_username: undefined, name: undefined, roles: undefined });
    await expect(verifyToken(token, config)).resolves.toMatchObject({ email: '', name: '', roles: [] });
  });

  it('passes through multiple roles', async () => {
    const user = await verifyToken(sign({ roles: ['marketing_manager', 'volunteer'] }), config);
    expect(user.roles).toEqual(['marketing_manager', 'volunteer']);
  });

  describe('rejects', () => {
    it('an expired token', async () => {
      await expect(verifyToken(sign({}, { expiresIn: -60 }), config)).rejects.toThrow(/expired/i);
    });

    it('a token for a different audience (another app)', async () => {
      await expect(verifyToken(sign({}, { audience: 'some-other-app' }), config)).rejects.toThrow(/audience/i);
    });

    it('a token from a different tenant', async () => {
      const other = `https://login.microsoftonline.com/99999999-9999-9999-9999-999999999999/v2.0`;
      await expect(verifyToken(sign({}, { issuer: other }), config)).rejects.toThrow(/issuer/i);
    });

    it('a token signed with the wrong private key', async () => {
      await expect(verifyToken(sign({}, { key: attacker.privateKey }), config)).rejects.toThrow(/signature/i);
    });

    it('a token with no oid claim', async () => {
      await expect(verifyToken(sign({ oid: undefined }), config)).rejects.toThrow('Token has no valid oid claim');
    });

    it.each(['not-a-guid', '', '12345', "x' OR '1'='1", 42])('a token whose oid is %p (not a GUID)', async (bad) => {
      await expect(verifyToken(sign({ oid: bad }), config)).rejects.toThrow('Token has no valid oid claim');
    });

    it('a token whose tid is a different tenant', async () => {
      await expect(verifyToken(sign({ tid: '99999999-9999-9999-9999-999999999999' }), config)).rejects.toThrow('different tenant');
    });

    it('an HS256 token signed with the public key as the secret (algorithm confusion)', async () => {
      const forged = jwt.sign({ sub: 'evil', roles: ['admin'] }, good.publicKey, {
        algorithm: 'HS256',
        keyid: KID,
        audience: CLIENT,
        issuer: ISSUER_V2,
        expiresIn: '1h',
      });
      await expect(verifyToken(forged, config)).rejects.toThrow();
    });

    it('a validly signed token that uses an algorithm other than RS256', async () => {
      const rs384 = sign({}, { algorithm: 'RS384' });
      await expect(verifyToken(rs384, config)).rejects.toThrow(/algorithm/i);
    });

    it('an unsigned (alg none) token', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT', kid: KID })).toString('base64url');
      const body = Buffer.from(
        JSON.stringify({ sub: 'evil', roles: ['admin'], aud: CLIENT, iss: ISSUER_V2, exp: Math.floor(Date.now() / 1000) + 3600 })
      ).toString('base64url');
      await expect(verifyToken(`${header}.${body}.`, config)).rejects.toThrow();
    });

    it('a malformed string', async () => {
      await expect(verifyToken('not-a-jwt', config)).rejects.toThrow('Invalid token structure');
    });

    it('a token with no kid in the header', async () => {
      const noKid = jwt.sign({ sub: 'x' }, good.privateKey, { algorithm: 'RS256', audience: CLIENT, issuer: ISSUER_V2 });
      await expect(verifyToken(noKid, config)).rejects.toThrow('Invalid token structure');
      expect(mockGetSigningKey).not.toHaveBeenCalled();
    });

    it('a token whose kid the JWKS does not know', async () => {
      mockGetSigningKey.mockRejectedValue(new Error('Signing key not found'));
      await expect(verifyToken(sign(), config)).rejects.toThrow('Signing key not found');
    });
  });

  it('builds the JWKS client for the tenant with caching and rate limiting on', async () => {
    mockJwksFactory.mockClear();
    // Fresh module registry: the JWKS client is a module-level singleton.
    let fresh: typeof import('../src/index');
    jest.isolateModules(() => {
      fresh = require('../src/index');
    });
    await fresh!.verifyToken(sign(), { ...config, jwksCacheTtl: 5000 });

    expect(mockJwksFactory).toHaveBeenCalledTimes(1);
    expect(mockJwksFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        jwksUri: `https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys`,
        cache: true,
        cacheMaxAge: 5000,
        rateLimit: true,
      })
    );
  });
});

describe('requireAuth', () => {
  function run(authorization: string | undefined, requiredRole?: Role) {
    const req: any = { headers: authorization === undefined ? {} : { authorization } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    return requireAuth(config, requiredRole)(req, res, next).then(() => ({ req, res, next }));
  }

  it('returns 401 when there is no Authorization header', async () => {
    const { res, next } = await run(undefined);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ code: 'UNAUTHORIZED', message: 'Missing bearer token' });
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 for a non-Bearer scheme', async () => {
    const { res, next } = await run('Basic dXNlcjpwYXNz');
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 for an invalid token and does not leak the reason', async () => {
    const { res, next } = await run('Bearer garbage');
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 for an expired token', async () => {
    const { res, next } = await run(`Bearer ${sign({}, { expiresIn: -60 })}`);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next and attaches req.user when no role is required', async () => {
    const { req, res, next } = await run(`Bearer ${sign()}`);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(req.user).toMatchObject({ oid: OID, roles: ['volunteer'] });
  });

  it('allows a user who holds the required role', async () => {
    const { next, res } = await run(`Bearer ${sign({ roles: ['marketing_manager'] })}`, 'marketing_manager');
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 403 when the user lacks the required role', async () => {
    const { res, next } = await run(`Bearer ${sign({ roles: ['volunteer'] })}`, 'marketing_manager');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ code: 'FORBIDDEN', message: 'Insufficient role' });
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 403 for a user with no roles at all', async () => {
    const { res, next } = await run(`Bearer ${sign({ roles: [] })}`, 'volunteer');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('lets admin through any role check', async () => {
    const { next, res } = await run(`Bearer ${sign({ roles: ['admin'] })}`, 'marketing_manager');
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('does not let marketing_manager satisfy an admin-only check', async () => {
    const { res, next } = await run(`Bearer ${sign({ roles: ['marketing_manager'] })}`, 'admin');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
