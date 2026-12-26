# Ads: naming contract

Fixed names for the ads manager (service `13-ads-manager`). Terraform: `infra/terraform/ads.tf`, `ads-secrets.tf`.
`<env>` is `frys-staging` today (`${name_prefix}-${environment}`). Other slices (A1, A2, B, D1, K1) use these names as written.

| Thing | Name |
|---|---|
| Service folder | `services/13-ads-manager` |
| API path | `/ads/v1/{proxy+}` on the shared HTTP API |
| DB role (and `DSQL_USER`) | `frys_ads` |
| Table prefix | `ad_` |
| Web API Lambda | `<env>-ads-api`, handler `dist/api.handler` |
| Executor Lambda | `<env>-ads-executor`, handler `dist/executor.handler` |
| Kill Lambda (separate, invoked directly) | `<env>-ads-kill`, handler `dist/kill.handler` |
| Queue (FIFO) | `<env>-ads-jobs.fifo`, dead letters `<env>-ads-jobs-dlq.fifo` |
| Roles | `<env>-ads-api-lambda`, `<env>-ads-executor-lambda`, `<env>-ads-kill-lambda` |

## Secrets (empty until a person stores them)

`frys/ads/meta`, `frys/ads/google`, `frys/ads/tiktok`, `frys/ads/x`, `frys/ads/amazon`

Store from your own terminal, never in chat or git:
`aws secretsmanager put-secret-value --secret-id frys/ads/meta --secret-string file://meta.json`

JSON shapes (names only): meta `{system_user_token, ad_account_id}`; google `{client_id, client_secret, refresh_token, login_customer_id, customer_id}`;
tiktok `{app_id, secret, access_token, advertiser_id}`; x `{client_id, client_secret, refresh_token, access_token, expires_at, account_id, funding_instrument_id}` (OAuth 2.0; the adapter rewrites refresh_token, access_token and expires_at);
amazon `{client_id, client_secret, refresh_token, profile_id}`.

## Who may read what

| | DB (`frys_ads`) | Queue | Ad secrets | Kill Lambda |
|---|---|---|---|---|
| API | yes | send | describe, read, write the 8 credential secrets, for Settings > Credentials only (`ads-credentials.tf`); never returns a value | invoke |
| Executor | yes | receive | read | no |
| Kill | yes | no | read | n/a |

## Settings on the Lambdas

- `ADS_ENABLED`, `ADS_LIVE_ALLOWED`: default `"false"` (API and executor). The kill Lambda ignores them on purpose.
- `ADS_JOBS_QUEUE_URL`, `ADS_KILL_FUNCTION`, `ADS_JOBS_MESSAGE_GRP` (`ads`): API.
- `ADS_SECRET_NAMES`: JSON map platform to secret name (executor, kill).
- `DSQL_USER=frys_ads`.

## Queue rule

The queue is FIFO. Every message MUST carry `MessageGroupId = "ads"` and a `MessageDeduplicationId` (use `ad_jobs.idempotency_key`).
That serializes the executor while the account cannot reserve concurrency (limit 10, see `reels.tf`). The queue tries each job once
(`maxReceiveCount 1`): a job with an unknown platform result is never retried by the queue.

## Switches (all off by default)

Terraform: `ads_enabled`, `ads_live_allowed`, `ads_executor_enabled` (queue to executor), `ads_executor_reserved_concurrency` and
`ads_kill_reserved_concurrency` (`-1` = none). Database flags (`ad_flags`, seeded false by A2) are a separate second layer.
