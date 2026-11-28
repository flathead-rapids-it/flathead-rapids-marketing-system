import express from 'express';
import { moderationRouter } from './routes/moderation.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'media-guard' }));

// Routes
app.use('/moderation', moderationRouter);

const PORT = process.env.PORT ?? 3003;
app.listen(PORT, () => {
  console.log(`Media Guard service running on port ${PORT}`);
});

export default app;
