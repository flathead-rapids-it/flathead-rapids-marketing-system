// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { assetsRouter } from './routes/assets.js';
import { statsRouter } from './routes/stats.js';
import { eventsRouter } from './routes/events.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-catalog' }));

// Routes
// Before assetsRouter, or /assets/:id would take "stats" as an id.
app.use('/assets/stats', statsRouter);
app.use('/assets', assetsRouter);
app.use('/events', eventsRouter);

export default app;
