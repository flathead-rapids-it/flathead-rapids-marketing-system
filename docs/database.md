# Database (Amazon Aurora DSQL)

One Aurora DSQL cluster holds every service's tables. Each service owns its own tables and never reads another's. DSQL is serverless Postgres-compatible SQL: no server to run, no network to set up, no password to store, and close to $0 when idle.

## How services connect

```
service (ECS task or Lambda)  --TLS-->  <cluster>.dsql.<region>.on.aws
   its IAM role makes a 15-minute sign-in token for each new connection
```

- On AWS, set `DSQL_ENDPOINT`. The shared client in `packages/db` signs in with the service's IAM role. Terraform sets this.
- For local work, set `DATABASE_URL` to an ordinary Postgres (see below).
- Both go through `createDb()` in `@frys/db`, so service code is the same either way.

## Create the tables

You need AWS credentials (`aws login`) and the cluster address from Terraform (`dsql_endpoint`).

```bash
npm run db:migrate -- --dsql <endpoint>            # apply pending migrations
npm run db:migrate -- --dsql <endpoint> --status   # list applied and pending, change nothing
npm run db:migrate -- --lint                       # check the SQL against DSQL's limits, no database needed
```

To change a table, add a new numbered file (for example `002_add_column.sql`). Never edit one that has already run.

## Writing SQL for DSQL

DSQL is not exactly Postgres. `npm run test:scripts` fails if a migration uses something it cannot run.

| Do not use | Use instead |
|---|---|
| Array columns (`TEXT[]`) | `JSONB` holding a list. Check the list with `jsonList()` from `@frys/db` before writing. |
| Triggers, functions, `CREATE EXTENSION` | Set `updated_at = NOW()` in the service's `UPDATE`. `gen_random_uuid()` is built in. |
| `CREATE INDEX` | `CREATE INDEX ASYNC IF NOT EXISTS` |
| GIN, GiST, partial indexes | A plain index. For tag search, `tags ?| $1` on JSONB, no index, fine at our size. |
| `TRUNCATE`, temp tables, sequences | `DELETE`, ordinary tables, UUID keys |
| Two schema changes in one transaction | The tool sends one statement at a time. Write every statement so it is safe to run twice (`IF NOT EXISTS`). |

**Write collisions.** DSQL never blocks. If two writes touch the same row at once, the later one fails with code `40001` and should be tried again. `@frys/db` retries a single statement up to 4 times. Code that runs several statements in one transaction must retry the whole transaction itself (none does today).

## Local development

You do not need AWS to run the tests: `npm test` mocks the database, and `npm run test:scripts` runs every migration against an in-memory Postgres.

To run a service against a real database on your machine, use Postgres from Homebrew:

```bash
brew install postgresql@16 && brew services start postgresql@16
createdb frys
DATABASE_URL=postgresql://localhost/frys npm run db:migrate
```

Then start a service with `DATABASE_URL=postgresql://localhost/frys`. The migration tool turns `CREATE INDEX ASYNC` into the plain form for ordinary Postgres.

Local Postgres is more forgiving than DSQL. The lint test is what keeps migrations DSQL-safe.

## Still to do before real data

1. **Per-service database roles.** Today every service connects as the DSQL `admin` role, so any service can read every table. Create one role per service with rights only on its own tables, using `AWS IAM GRANT`, and switch the IAM permission from `dsql:DbConnectAdmin` to `dsql:DbConnect`. Set `DSQL_USER` for each service.
2. **Backups.** DSQL backups run through AWS Backup, which is not set up. Add a backup plan, and test a restore.
3. **A separate production cluster.** Keep `staging` for testing with fake data. Production gets its own cluster with deletion protection (Terraform turns that on when `environment = "production"`).

## Cost

Billed per use: the first 100,000 DPUs (units of database work) and 1 GB of storage each month are free, then per DPU and per GB ([AWS pricing](https://aws.amazon.com/rds/aurora/dsql/pricing/)). At this system's size, expect a few dollars a month at most. This is an estimate until a real bill arrives.
