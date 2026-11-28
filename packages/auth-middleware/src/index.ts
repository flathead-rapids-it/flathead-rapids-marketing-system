import jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';

export type Role = 'admin' | 'marketing_manager' | 'volunteer';

export interface AuthUser {
  sub: string;       // Entra object ID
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

  return {
    sub: payload.sub as string,
    email: (payload.preferred_username ?? payload.email ?? '') as string,
    name: (payload.name ?? '') as string,
    roles: (payload.roles ?? []) as Role[],
    iat: payload.iat as number,
    exp: payload.exp as number,
  };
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
      const user = await verifyToken(token, config);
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
