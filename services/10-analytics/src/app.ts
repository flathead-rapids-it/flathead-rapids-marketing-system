// The Express app, without a server. api.ts runs it on AWS Lambda.
// M1 is the skeleton: health and the registry. The read routes arrive in M3 (design section 8).
import express from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { createRoutes } from './routes/index.js';
import { DIMS, METRICS, registryHash } from './core/registry.js';

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface AppDeps {
  db: Queryable;
}

const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };

export function createApp(deps: AppDeps) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const authConfig = { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! };
  const team = requireAuth(authConfig, 'marketing_manager'); // admin passes too

  // A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx.
  app.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'analytics' }));

  // Metric definitions, dimensions, and the platforms that have an account. Never returns credential_ref.
  app.get('/registry', team, ah(async (_req, res) => {
    const [platforms, accounts] = await Promise.all([
      deps.db.query('SELECT platform, side, display_name, enabled FROM meas_platform ORDER BY platform'),
      deps.db.query('SELECT id, platform, platform_account_id, display_name, currency, status FROM meas_account ORDER BY platform, display_name'),
    ]);
    res.set('Cache-Control', 'private, max-age=60');
    res.json({
      hash: registryHash(),
      metrics: METRICS,
      dimensions: DIMS,
      platforms: platforms.rows.map((p) => ({ ...p, accounts: accounts.rows.filter((a) => a.platform === p.platform) })),
    });
  }));

  app.use(createRoutes(deps, { team }));

  // Last stop: never echo internals.
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(JSON.stringify({ msg: 'request failed', error: err instanceof Error ? err.message : 'unknown' }));
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  return app;
}
