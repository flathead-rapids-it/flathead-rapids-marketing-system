import jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';
import { createHmac, timingSafeEqual } from 'node:crypto';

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
  /** Set when the caller is a scheduled post, not a signed-in person. */
  via?: 'scheduler';
  /** With via 'scheduler': the one campaign this token may touch. */
  campaignId?: string;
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

const SERVICE_TOKEN_SECONDS = 300;

const sign = (key: string, oid: string, campaignId: string, exp: number) =>
  createHmac('sha256', key).update(`${oid}|${campaignId}|${exp}`).digest('hex');

/**
 * Scheduled posts run with no signed-in user. The Planner mints a short token that names the manager
 * who scheduled it and ONE campaign, valid about 5 minutes:
 *   sched:<oid>:<campaign_id>:<exp unix seconds>:<hex hmac-sha256(key, "oid|campaign_id|exp")>
 * The key itself never goes on the wire. Needs SCHEDULER_SERVICE_KEY (Secrets Manager).
 */
export function mintServiceToken(oid: string, campaignId: string, key: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SERVICE_TOKEN_SECONDS;
  const o = oid.toLowerCase();
  const c = campaignId.toLowerCase();
  return `sched:${o}:${c}:${exp}:${sign(key, o, c, exp)}`;
}

/**
 * Checks a token from mintServiceToken. Accepts the current key or SCHEDULER_SERVICE_KEY_PREVIOUS
 * (so a key can be rotated without failing posts). Grants marketing_manager only, never admin, and
 * marks the user via 'scheduler' with its campaign: requireAuth then allows only a short list of routes.
 * Returns null for any other token, so normal JWT checking goes on.
 */
export function verifyServiceToken(
  token: string,
  keys: (string | undefined)[] = [process.env.SCHEDULER_SERVICE_KEY, process.env.SCHEDULER_SERVICE_KEY_PREVIOUS],
  nowMs = Date.now()
): AuthUser | null {
  if (!token.startsWith('sched:')) return null;
  const parts = token.split(':');
  if (parts.length !== 5) return null;
  const [, oid, campaignId, expText, mac] = parts;
  if (!GUID_RE.test(oid) || !GUID_RE.test(campaignId) || !/^\d{1,12}$/.test(expText) || !/^[0-9a-f]{64}$/.test(mac)) return null;
  const exp = Number(expText);
  const now = Math.floor(nowMs / 1000);
  if (exp < now || exp > now + SERVICE_TOKEN_SECONDS + 60) return null;
  const given = Buffer.from(mac, 'hex');
  const ok = keys.some((key) => key && timingSafeEqual(given, Buffer.from(sign(key, oid.toLowerCase(), campaignId.toLowerCase(), exp), 'hex')));
  if (!ok) return null;
  return {
    oid: oid.toLowerCase(), email: '', name: 'Scheduled post', roles: ['marketing_manager'], iat: now, exp,
    via: 'scheduler', campaignId: campaignId.toLowerCase(),
  };
}

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const VIEW_URL = new RegExp(`/(?:variants|reels)/${ID}/view-url$`, 'i'); // Studio (photo variants and Reels)
const CAMPAIGN_READ = new RegExp(`/campaigns/(${ID})(?:/assets|/reel)?$`, 'i'); // Planner, called back by the Publisher
// The same for an objective: the objective and one of its media items (the token names the OBJECTIVE).
const OBJECTIVE_READ = new RegExp(`/objectives/(${ID})(?:/items/${ID})?$`, 'i');

/**
 * The only requests a scheduler token may make: Studio view-url, Publisher publish for ITS campaign,
 * and the Planner reads the Publisher makes for ITS campaign. Anything else is refused.
 */
export function serviceRouteAllowed(user: AuthUser, method: string, path: string, body: any): boolean {
  if (user.via !== 'scheduler') return true;
  const p = path.split('?')[0];
  if (method === 'GET' && VIEW_URL.test(p)) return true;
  if (method === 'POST' && /\/publish$/.test(p)) return typeof body?.campaign_id === 'string' && body.campaign_id.toLowerCase() === user.campaignId;
  if (method === 'GET') return (CAMPAIGN_READ.exec(p) ?? OBJECTIVE_READ.exec(p))?.[1]?.toLowerCase() === user.campaignId;
  return false;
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
      if (!serviceRouteAllowed(user, req.method, req.originalUrl ?? req.url ?? '', req.body)) {
        return res.status(403).json({ code: 'FORBIDDEN', message: 'This token cannot do that' });
      }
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
