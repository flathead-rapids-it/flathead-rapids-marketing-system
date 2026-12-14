// The Express app, without a server. index.ts runs it locally; api.ts runs it on AWS Lambda.
import express, { type NextFunction, type Request, type Response } from 'express';
import { HttpError } from './lib/errors.js';
import { routers } from './routes/index.js';

const app = express();

// Browsers send OPTIONS with no sign-in before every call that carries Authorization or a JSON body.
// Answer 204 with the CORS headers BEFORE anything else, so no route (new or old) can answer a preflight with 401.
// (Past failures: PR #108 analytics, PR #118 ingest.) API Gateway answers the real preflight in production and has
// its own allow-list; this is the same answer for local runs and for the test.
const DEFAULT_ORIGINS = ['https://marketing.flatheadrapids.com', 'https://upload.flatheadrapids.com'];
export const allowedOrigins = (): string[] =>
  [...DEFAULT_ORIGINS, ...(process.env.CORS_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];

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

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'mail' }));

for (const r of routers) app.use('/', r);

app.use((_req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'No such route' }));

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ code: err.code, message: err.message });
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return res.status(err.status ?? 400).json({ code: 'BAD_REQUEST', message: 'Send valid JSON (up to 100 KB)' });
  // A unique key lost a race that the checks could not see.
  if (err?.code === '23505') return res.status(409).json({ code: 'DUPLICATE', message: 'That record already exists' });
  console.error('mail error', { code: err?.code, message: err?.message });
  res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
});

export default app;
