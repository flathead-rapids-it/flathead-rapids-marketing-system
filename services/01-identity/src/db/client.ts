import { createDb } from '@frys/db';

// Aurora DSQL on AWS (DSQL_ENDPOINT), or a plain Postgres URL for local work (DATABASE_URL).
export const db = createDb();
