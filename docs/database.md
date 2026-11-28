# Database (Supabase Postgres)

One Postgres database, free tier to start. Each service owns its own tables and never reads another service's tables. Migrations live in `services/<name>/src/db/migrations/`.

## One-time setup

1. Create a free project at [supabase.com](https://supabase.com). Region: **West US (Oregon)**, to sit next to AWS `us-west-2`. Pick a long database password and save it in your password manager.
2. In the project, click **Connect**, choose **Session pooler**, and copy the connection string. It looks like `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   - Use the **session pooler**, not "Direct connection". The direct address is IPv6 only, and our servers use IPv4.
3. Save it to a private file. This keeps the password out of chat, shell history, and git:
   ```bash
   cd <repo>
   mkdir -p .secrets && chmod 700 .secrets
   read -rs "DBURL?Paste the connection string, then press Enter: " && printf '%s' "$DBURL" > .secrets/database_url && chmod 600 .secrets/database_url && unset DBURL
   ```
   If the password has special characters (`@ : / ? # %`), URL-encode them in the string first.
4. In the Supabase project, open **Settings, Data API** and turn the Data API **off**. We never use it, and turning it off removes the public web API entirely.
5. Create the tables:
   ```bash
   npm run db:migrate
   ```

## Day to day

| Command | What it does |
|---|---|
| `npm run db:migrate` | Applies new migrations, then locks every table down. Safe to rerun. |
| `npm run db:migrate -- --status` | Lists what is applied and what is pending. Changes nothing. |
| `npm run db:migrate -- --check` | Fails if any table lacks row-level security. Changes nothing. |
| `npm run test:scripts` | Runs every migration against an in-memory Postgres. No server needed. |

To change a table, add a new numbered file (for example `002_add_column.sql`). Never edit one that has already run.

## Try the sign-in against the real service, on your machine

This proves our server accepts a real Microsoft sign-in. It needs the database only, not AWS.

Terminal 1, the ingest service (listens on this machine only):
```bash
cd <repo>
npm run build -w @frys/auth-middleware -w @frys/event-schemas -w @frys/media-ingest
DATABASE_URL="$(cat .secrets/database_url)" HOST=127.0.0.1 PORT=3002 \
CORS_ALLOW_ORIGINS=http://localhost:3000 \
ENTRA_TENANT_ID=<tenant id> ENTRA_CLIENT_ID=<client id> \
node services/02-media-ingest/dist/index.js
```

Terminal 2, the portal:
```bash
npm run dev -w @frys/upload-portal
```

Open `http://localhost:3000/debug`, sign in, and click **Ask the ingest API**. A team member sees a green "accepted as a team member" message. The test creates one empty upload session. Uploading a real file also needs the AWS storage, which comes with the deploy.

## Why the lock-down matters

Supabase exposes every table in its `public` schema through a web API that anyone holding the project's public key can call, unless row-level security is on. Our tables hold consent records for children. `db:migrate` turns row-level security on for every table, with no policies, and removes the web API roles' table rights. Our services connect as the database owner, so they are not affected. Tests prove both halves: the public roles can read everything before the lock-down and nothing after, and the owner can still read and write.

Turn the Data API off as well (step 4). Then there are two locks, not one.

## Production

Use **two projects**:

| Project | Plan | Use |
|---|---|---|
| `frys-test` | Free ($0) | Local testing and the first deploy. Test data only. |
| `frys-prod` | **Pro ($25/month)** | Real data, from the day real families are involved. |

Why not Free for real data: Free projects **pause after 1 week of inactivity** and have **no automatic backups**. A paused database takes the whole system down, and a lost one cannot be recovered. Pro never pauses and keeps 7 days of daily backups. Point-in-time recovery is a further add-on ($100/month) and is probably not needed yet.

Terraform stores the connection string in AWS Secrets Manager and gives it to each service (`database_url`). To go live, create `frys-prod`, run `npm run db:migrate` against it, and change `database_url`. Nothing else changes.
