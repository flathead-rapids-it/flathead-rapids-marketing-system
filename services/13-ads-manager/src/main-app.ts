// The real app. The routes get the database, the job queue and the kill Lambda from routes/wire.ts.
// POST /geo/resolve still answers 503 NOT_CONFIGURED: the API Lambda has no platform credentials, so resolving stays in the executor.
import { createApp } from './app.js';
import { discoverAdapters } from './adapters/index.js';
import { realApiDeps } from './routes/wire.js';

export default createApp({ adapters: discoverAdapters(), ...realApiDeps() });
