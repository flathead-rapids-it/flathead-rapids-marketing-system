import express from 'express';
import { playersRouter } from './routes/players.js';
import { consentRouter } from './routes/consent.js';
import { assetLinksRouter } from './routes/assetLinks.js';
import { overridesRouter } from './routes/overrides.js';
import { configRouter } from './routes/config.js';

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'consent-rights' }));

// Routes
app.use('/players', playersRouter);
app.use('/consent', consentRouter);
app.use('/asset-links', assetLinksRouter);
app.use('/overrides', overridesRouter);
app.use('/config', configRouter);

const PORT = process.env.PORT ?? 3004;
app.listen(PORT, () => {
  console.log(`Consent & Rights service running on port ${PORT}`);
});

export default app;
