// The Express app of the SEPARATE credentials Lambda (frys-<env>-ads-credentials). It serves only /credentials*.
// Why apart from the ads web API: this is the only function allowed to read ad credentials from Secrets Manager for the
// portal. The web API keeps NO secret access, so a hole in it cannot reach a credential (review H2).
// Same rules as the web API: CORS preflight answered before sign-in, sign-in by Entra token, and ADMIN ONLY on every route.
import express, { type NextFunction, type Request, type Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { allowedOrigins } from '../cors.js';
import { createCredentialsRouter, type CredentialsDeps } from '../routes/credentials.js';

export function createCredentialsApp(deps: CredentialsDeps) {
  const app = express();

  // Browsers send OPTIONS with no sign-in; answer 204 BEFORE auth (learned from PR #108 and #118).
  app.use((req, res, next) => {
    if (req.method !== 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (origin && allowedOrigins().includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.setHeader('Vary', 'Origin');
    res.sendStatus(204);
  });

  app.use(express.json({ limit: '100kb' }));

  const auth = requireAuth({ tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! }, 'marketing_manager');
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'ads-credentials' }));
  app.use('/', createCredentialsRouter(deps, auth)); // adminOnly is applied on every route inside

  app.use((_req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'No such route' }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      return res.status(err.status ?? 400).json({ code: 'BAD_REQUEST', message: 'Send valid JSON (up to 100 KB)' });
    }
    // The class only: a message could carry text from a platform or an SDK.
    console.error('ads-credentials error', err?.name ?? 'Error');
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  return app;
}
