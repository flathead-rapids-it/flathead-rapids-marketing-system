// The real app: real database. Tests use createApp from app.ts with a fake.
import { createDb } from '@frys/db';
import { createApp } from './app.js';

export default createApp({
  // A function handles one request at a time, so it needs very few connections.
  db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
});
