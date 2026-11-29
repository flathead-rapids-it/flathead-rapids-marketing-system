// The real app: real database, real fetch. Tests use createApp from app.ts with fakes.
import { createDb } from '@frys/db';
import { createApp } from './app.js';

export default createApp({
  // A function handles one request at a time, so it needs very few connections.
  db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
  fetch: globalThis.fetch,
});
