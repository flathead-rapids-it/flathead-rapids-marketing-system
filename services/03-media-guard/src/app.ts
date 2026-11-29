// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { moderationRouter } from './routes/moderation.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-guard' }));

// Routes
app.use('/moderation', moderationRouter);

export default app;
