// The Express app, without a server. api.ts runs it on AWS Lambda.
import express, { type NextFunction, type Request, type Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { createRouters, type RouteDeps } from './routes/index.js';

export type AppDeps = RouteDeps;

// Browsers send OPTIONS with no sign-in before a call that carries Authorization or a JSON body.
// Answer 204 with the CORS headers BEFORE auth, so no route can answer a preflight with 401
// (past failures: PR #108 analytics, PR #118 ingest). API Gateway answers the real preflight in production;
// this is the same answer for local runs and tests.
const DEFAULT_ORIGINS = ['https://marketing.flatheadrapids.com', 'https://upload.flatheadrapids.com'];
export const allowedOrigins = (): string[] =>
  [...DEFAULT_ORIGINS, ...(process.env.CORS_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];

export function createApp(deps: AppDeps) {
  const app = express();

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

  const authConfig = { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! };
  const team = requireAuth(authConfig, 'marketing_manager'); // admin passes too

  // Open on purpose: no data, no secrets.
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'ads-manager' }));

  for (const r of createRouters(deps, team)) app.use('/', r);

  app.use((_req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'No such route' }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      return res.status(err.status ?? 400).json({ code: 'BAD_REQUEST', message: 'Send valid JSON (up to 100 KB)' });
    }
    // The message may hold platform text; log the class only.
    console.error('ads-manager error', err?.name ?? 'Error');
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  return app;
}
