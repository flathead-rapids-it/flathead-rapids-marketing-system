import express from 'express';
import { uploadsRouter } from './routes/uploads.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-ingest' }));

// Routes
app.use('/uploads', uploadsRouter);

const PORT = process.env.PORT ?? 3002;
app.listen(PORT, () => {
  console.log(`Media Ingest service running on port ${PORT}`);
});

export default app;
