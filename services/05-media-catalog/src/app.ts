// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { assetsRouter } from './routes/assets.js';
import { statsRouter } from './routes/stats.js';
import { eventsRouter } from './routes/events.js';
import { bulkRouter } from './routes/bulk.js';
import { tagsRouter } from './routes/tags.js';
import { collectionsRouter } from './routes/collections.js';
import { viewsRouter } from './routes/views.js';
import { libraryRouter } from './routes/library.js';
import { activityRouter } from './routes/activity.js';
import { duplicatesRouter } from './duplicates.js';

const app = express();
app.use(express.json());

// A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx.
// Before every route, so no router (new or old) can answer a preflight with 401.
app.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-catalog' }));

// Routes
// Before assetsRouter, or /assets/:id would take "stats" or "bulk" as an id.
app.use('/assets/stats', statsRouter);
app.use('/assets/bulk', bulkRouter);
app.use('/assets/:id/activity', activityRouter);
app.use('/assets/:id/duplicates', duplicatesRouter);
app.use('/assets', assetsRouter);
app.use('/events', eventsRouter);
app.use('/tags', tagsRouter);
// Empty until D2 (library search), D3 (collections, saved views): they fill their own files, not this one.
app.use('/collections', collectionsRouter);
app.use('/views', viewsRouter);
app.use('/library', libraryRouter);

export default app;
