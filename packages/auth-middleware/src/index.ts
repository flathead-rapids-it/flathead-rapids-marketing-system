import jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';
import { timingSafeEqual } from 'node:crypto';

export type Role = 'admin' | 'marketing_manager' | 'volunteer';

export interface AuthUser {
  /**
   * Entra object ID (the `oid` claim): an immutable GUID, lowercase, the same in
   * every app for this user. This is THE user key; store it, never `sub`.
   * (`sub` is pairwise per app registration, so it differs between our apps.)
   */
  oid: string;
  email: string;
  name: string;
  roles: Role[];
  iat: number;
  exp: number;
}

export interface AuthConfig {
  tenantId: string;
  clientId: string;
  /** Cache TTL for JWKS keys in ms. Default: 3_600_000 (1 hour) */
  jwksCacheTtl?: number;
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let jwksClient: jwksRsa.JwksClient | null = null;

function getJwksClient(tenantId: string, cacheTtl: number): jwksRsa.JwksClient {
  if (!jwksClient) {
    jwksClient = jwksRsa({
      jwksUri: `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`,
      cache: true,
      cacheMaxEntries: 5,
      cacheMaxAge: cacheTtl,
      rateLimit: true,
    });
  }
  return jwksClient;
}

/**
 * Validates an Entra ID JWT and returns the decoded user payload.
 * Throws if the token is invalid, expired, or issued for the wrong audience.
 */
export async function verifyToken(token: string, config: AuthConfig): Promise<AuthUser> {
  const { tenantId, clientId, jwksCacheTtl = 3_600_000 } = config;
  const client = getJwksClient(tenantId, jwksCacheTtl);

  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === 'string' || !decoded.header.kid) {
    throw new Error('Invalid token structure');
  }

  const key = await client.getSigningKey(decoded.header.kid);
  const signingKey = key.getPublicKey();

  const payload = jwt.verify(token, signingKey, {
    algorithms: ['RS256'], // Entra signs with RS256; pinning blocks algorithm-confusion attacks
    audience: clientId,
    issuer: [
      `https://login.microsoftonline.com/${tenantId}/v2.0`,
      `https://sts.windows.net/${tenantId}/`,
    ],
  }) as jwt.JwtPayload;

  // Defence in depth: the issuer check already pins the tenant.
  if (typeof payload.tid === 'string' && payload.tid.toLowerCase() !== tenantId.toLowerCase()) {
    throw new Error('Token is from a different tenant');
  }

  if (typeof payload.oid !== 'string' || !GUID_RE.test(payload.oid)) {
    throw new Error('Token has no valid oid claim');
  }

  return {
    oid: payload.oid.toLowerCase(),
    email: (payload.preferred_username ?? payload.email ?? '') as string,
    name: (payload.name ?? '') as string,
    roles: (payload.roles ?? []) as Role[],
    iat: payload.iat as number,
    exp: payload.exp as number,
  };
}

/**
 * Scheduled posts run with no signed-in user, so the Planner sends `Bearer sched:<oid>:<key>`.
 * <key> is the shared SCHEDULER_SERVICE_KEY (Secrets Manager), <oid> the manager who scheduled it.
 * Accepted only where that env var is set (Planner, Studio, Publisher). Grants marketing_manager only.
 * Returns null for any other token, so normal JWT checking goes on.
 */
export function verifyServiceToken(token: string, key = process.env.SCHEDULER_SERVICE_KEY): AuthUser | null {
  if (!key || !token.startsWith('sched:')) return null;
  const [, oid = '', ...rest] = token.split(':');
  const given = Buffer.from(rest.join(':'));
  const want = Buffer.from(key);
  if (!GUID_RE.test(oid) || given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const now = Math.floor(Date.now() / 1000);
  return { oid: oid.toLowerCase(), email: '', name: 'Scheduled post', roles: ['marketing_manager'], iat: now, exp: now + 300 };
}

/**
 * Express/Fastify-compatible middleware factory.
 * Attaches the verified user to req.user on success.
 * Returns 401 if token is missing, 403 if the required role is not present.
 */
export function requireAuth(config: AuthConfig, requiredRole?: Role) {
  return async (req: any, res: any, next: any) => {
    const authHeader: string | undefined = req.headers?.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Missing bearer token' });
    }

    const token = authHeader.slice(7);
    try {
      const user = verifyServiceToken(token) ?? (await verifyToken(token, config));
      req.user = user;

      if (requiredRole && !user.roles.includes(requiredRole)) {
        // Admin can always do anything
        if (!user.roles.includes('admin')) {
          return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
        }
      }

      next();
    } catch (err) {
      return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
    }
  };
}
