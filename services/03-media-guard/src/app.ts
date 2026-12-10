// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { moderationRouter } from './routes/moderation.js';

const app = express();
app.use(express.json());

// A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx.
// Before every route, so no router can answer a preflight with 401 and make the browser block the call.
app.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-guard' }));

// Routes
app.use('/moderation', moderationRouter);

export default app;
