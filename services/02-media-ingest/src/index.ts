import express from 'express';
import { optionalCors } from './cors.js';
import { uploadsRouter } from './routes/uploads.js';

const app = express();
app.use(optionalCors(process.env.CORS_ALLOW_ORIGINS));
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-ingest' }));

// Routes
app.use('/uploads', uploadsRouter);

const PORT = Number(process.env.PORT ?? 3002);
// Containers need 0.0.0.0. For local testing set HOST=127.0.0.1 so only this machine can connect.
const HOST = process.env.HOST ?? '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`Media Ingest service running on ${HOST}:${PORT}`);
});

export default app;
