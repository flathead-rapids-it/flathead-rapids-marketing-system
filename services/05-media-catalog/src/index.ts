import express from 'express';
import { assetsRouter } from './routes/assets.js';
import { eventsRouter } from './routes/events.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-catalog' }));

// Routes
app.use('/assets', assetsRouter);
app.use('/events', eventsRouter);

const PORT = process.env.PORT ?? 3005;
app.listen(PORT, () => {
  console.log(`Media Catalog service running on port ${PORT}`);
});

export default app;
