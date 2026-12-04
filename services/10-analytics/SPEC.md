# Service: Analytics (measurement)

This replaces the earlier ad-platform reporting draft (Meta Ads webhook, last-click attribution, goal pace). Those ideas return in Phase 3 (paid media) as adapters on the model below. Full design and research: `.review/measurement-design.md`.

## Purpose

Show, for each post, Reel and (later) ad, how it performed, on one platform-neutral model, and say plainly when a platform does not report a number.

## Model (migration 001)

| Layer | Table | Notes |
| --- | --- | --- |
| Native | `meas_native_obs` | What the API returned. Append-only. Key includes the schedule `slot`, so a rerun cannot double count. |
| Mapping | `meas_metric_map` | Native name to canonical name: scale, dimensions, quality. Cache of `src/registry/map.<platform>.json`. |
| Canonical | `meas_obs`, `meas_obs_daily`, `meas_curve` | Dashboards read only these and the rollups. |
| Rollups | `meas_rollup_daily` | Sums only `ok` rows. Unique metrics are never added across objects. |
| Things measured | `meas_platform`, `meas_account`, `meas_object`, `meas_link` | One object table for organic and paid. `meas_link` ties an object to our campaign. |
| State | `meas_adapter_state`, `meas_run` | Rate-limit memory and run log. |

Registry: `src/registry/metrics.json` (38 canonical metrics) and `dims.json` (18 dimensions) are the reviewed source. The tables are a cache.

## Availability

A value exists only when availability is `ok`. Otherwise it is NULL with a reason: `na` (not offered, empty response), `pending` (settling), `restricted` (platform threshold), `error` (call failed). Never stored as 0. A real zero is `ok`.

## Derived metrics

Computed at read time in `src/core/derive.ts` from rollup sums. A result is `na` when any needed input is missing, pending, or `na` for an included object. Rates are never averaged.

## Code layout

| Path | Job |
| --- | --- |
| `src/core/` | Types, availability rules, mapping engine, derive, registry loader. Pure. |
| `src/routes/` | Read routes. M1 mounts an empty router; M3 fills it. |
| `src/adapters/` | Facebook and Instagram adapters, the read-only Graph client, shared schedule and error sorting. |
| `src/collector/` | `tick` (fetch what is due), `account_daily` (registry sync, discover posts), `discover` (`scope: posts` every 6 h, `scope: stories` every hour for Instagram Stories; no scope reads both. Finds every post on each enabled Facebook Page and Instagram account, ours or not, and links only ids found in `published_posts`; window `MEASURE_BACKFILL_DAYS`, default 90, then 7 days), `daily` (no Meta call; after every tick and `account_daily`, turns lifetime counters into `meas_obs_daily` rows: growth between two reads, last read for reach-type metrics; re-reads the last 5 days; `{action:"daily",days:N}` rebuilds N days), `remap`. Entry: `src/collector-lambda.ts`. |
| `src/registry/map.*.json` | Native name to canonical metric, per platform. `status: probe` rules are stored natively, never shown, until their unit is verified. |
| `src/app.ts`, `api.ts`, `main-app.ts` | Express app and Lambda entry. |

## API

See `openapi/openapi.yaml`. M1 serves `GET /health` (no sign-in) and `GET /registry` (marketing_manager or admin). All other routes are the contract for M3.

## Security

- Every route except `/health` needs the shared `requireAuth` with `marketing_manager` (admin passes).
- Database role `frys_analytics` owns the `meas_*` tables and may only SELECT `campaigns`, `campaign_reels`, `campaign_assets`, `published_posts`, `reel_renders` (scripts/lib/db-roles.mjs).
- Credentials are never stored in tables: `meas_account.credential_ref` holds a Secrets Manager name.
- The web API has no secrets and makes no platform calls. The collector Lambda reads the existing Meta token secret and sends GET requests only. It makes no call while `meas_platform.enabled` is false, which is the default for both platforms (the owner turns a platform on after the first live Reel check).
- New posts are found by reading `published_posts` (no Publisher event). Raw answers go to the private measure-raw bucket (400-day expiry).

## Limits (Aurora DSQL)

3,000 rows changed per transaction, 5 minutes per transaction, primary key of 1 KiB. Writers batch at 500 rows or fewer, never hold a transaction open across an HTTP call, and cap `dim_key` at about 200 characters.
