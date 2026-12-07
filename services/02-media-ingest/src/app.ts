// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { optionalCors } from './cors.js';
import { uploadsRouter } from './routes/uploads.js';
import { createVerifyRouter } from './routes/verify.js';
import { settingsRouter } from './routes/settings.js';

const app = express();
app.use(optionalCors(process.env.CORS_ALLOW_ORIGINS));
// A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx
// before any route (the settings router answers 401 to a call without a token).
app.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-ingest' }));

// Routes
app.use('/uploads', uploadsRouter);
app.use('/verify', createVerifyRouter());
app.use('/settings', settingsRouter);

export default app;
