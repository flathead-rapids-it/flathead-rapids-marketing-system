// The real app. A2a has no database and no platform credentials, so nothing is wired in yet:
// POST /geo/resolve answers 503 NOT_CONFIGURED until the executor slice supplies a resolve context.
import { createApp } from './app.js';
import { discoverAdapters } from './adapters/index.js';

export default createApp({ adapters: discoverAdapters() });
