import type { RequestHandler } from 'express';

/**
 * Local testing only. In AWS, API Gateway handles CORS, so leave
 * CORS_ALLOW_ORIGINS unset there and this does nothing.
 *
 * Set CORS_ALLOW_ORIGINS to a comma-separated list of exact origins, for example
 * http://localhost:3000. Only those origins are allowed. Never "*".
 */
export function optionalCors(allowOrigins: string | undefined): RequestHandler {
  const allowed = new Set(
    (allowOrigins ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  );
  if (allowed.size === 0) return (_req, _res, next) => next();

  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };
}
