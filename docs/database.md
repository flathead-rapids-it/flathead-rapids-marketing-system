# Database (Amazon Aurora DSQL)

One Aurora DSQL cluster holds every service's tables. Each service owns its own tables and never reads another's. DSQL is serverless Postgres-compatible SQL: no server to run, no network to set up, no password to store, and close to $0 when idle.

## How services connect

```
service (Lambda)  --TLS-->  <cluster>.dsql.<region>.on.aws
   its IAM role makes a 15-minute sign-in token for each new connection
```

- On AWS, set `DSQL_ENDPOINT`. The shared client in `packages/db` signs in with the service's IAM role. Terraform sets this.
- For local work, set `DATABASE_URL` to an ordinary Postgres (see below).
- Both go through `createDb()` in `@frys/db`, so service code is the same either way.

## The staging cluster

| | |
|---|---|
| Region | **us-east-2 (Ohio)**. Flathead Rapids' AWS organization blocks every other region, so everything lives here. |
| Cluster id | `fzuirsh3m6z5mnxqctjzndnpey` |
| Endpoint | `fzuirsh3m6z5mnxqctjzndnpey.dsql.us-east-2.on.aws` |
| Account | `228729941513` |
| Deletion protection | On |

It was created by hand (AWS CLI) for the trial. Before the first `terraform apply`, hand it to Terraform so it does not make a second one:

```bash
cd infra/terraform
terraform import aws_dsql_cluster.main fzuirsh3m6z5mnxqctjzndnpey
```

### What the trial proved (run against this real cluster)

- All 5 migrations apply on the first try. 14 tables, all 19 indexes built in the background.
- `npm run db:smoke` passes 15 of 15 checks: every kind of query the services run (JSON lists, tag search with `?|`, `COALESCE` updates, `ON CONFLICT DO NOTHING`, foreign keys and cascades, unique rules, check rules, the `NOW() + INTERVAL` default).
- Write collisions are real and our retry handles them. With retries off, 2 of 4 simultaneous writes to one row failed with `40001 (OC000)`. Through `@frys/db`, all 4 landed.
- The real ingest service started against the cluster with IAM sign-in and answered requests correctly.

## Create the tables

You need AWS credentials (`aws login`) and the cluster address from Terraform (`dsql_endpoint`).

```bash
npm run db:migrate -- --dsql <endpoint>            # apply pending migrations
npm run db:migrate -- --dsql <endpoint> --status   # list applied and pending, change nothing
npm run db:migrate -- --lint                       # check the SQL against DSQL's limits, no database needed
npm run db:smoke -- <endpoint> us-east-2           # run the services' real SQL against the cluster (writes and deletes a few test rows)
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

## Per-service database roles (done on staging)

Each service signs in as its own role (`frys_identity`, `frys_ingest`, `frys_guard`, `frys_consent`, `frys_catalog`), allowed only its own tables. The consent audit log and the catalog's `asset_activity` can only be added to. The catalog may DELETE from `asset_tags` (removing a tag from a photo), `collections`, `collection_assets` and `saved_views`, and nothing else. Set up per environment, after migrations (each new table needs a rerun before the Lambda that writes it is deployed):

```bash
node scripts/db-roles.mjs --dsql <endpoint> --account <aws-account-id> --prefix frys-staging
```

Then `db_service_roles = true` in Terraform. That sets `DSQL_USER` per service and swaps `dsql:DbConnectAdmin` for `dsql:DbConnect`. A new table needs a line in `scripts/lib/db-roles.mjs` and a rerun.

## Backups (done on staging)

AWS Backup copies the cluster daily at 09:00 UTC and keeps each copy 35 days (`infra/terraform/backup.tf`).

**Restore (tested 2026-11-29: every table matched).** A restore makes a NEW cluster; the old one is untouched.

1. AWS Console -> AWS Backup -> Backup vaults -> `frys-staging-backups` -> pick a recovery point -> Restore. Or:
   `aws backup start-restore-job --recovery-point-arn <arn> --iam-role-arn <frys-staging-backup role arn> --resource-type DSQL --metadata '{}'`
2. Wait for the job to show Completed. Note the new cluster id.
3. Recreate the service logins on the new cluster (they live in the database, so a backup made before they existed has none):
   `node scripts/db-roles.mjs --dsql <new-id>.dsql.us-east-2.on.aws --account <aws-account-id>`
4. Point Terraform at the new cluster (`imports.tf` and `aws_dsql_cluster.main`), apply, and redeploy the Lambdas.

## Still to do before real data

1. **A separate production cluster.** Keep `staging` for testing with fake data. Production gets its own cluster with deletion protection (Terraform turns that on when `environment = "production"`).

## Cost

Billed per use: the first 100,000 DPUs (units of database work) and 1 GB of storage each month are free, then per DPU and per GB ([AWS pricing](https://aws.amazon.com/rds/aurora/dsql/pricing/)). At this system's size, expect a few dollars a month at most. This is an estimate until a real bill arrives.
