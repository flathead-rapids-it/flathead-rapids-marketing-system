# 13-ads-manager

Paid ads with geo targeting. Names: `docs/ads-naming.md`. Design: the ads design notes; shared model and adapter interface: `packages/ads-core`.

## State (A2a, skeleton)
- Express app (`src/app.ts`), Lambda entry `src/api.ts` (`/ads/v1`), real wiring `src/main-app.ts`.
- `OPTIONS` answers 204 with CORS headers before sign-in. `/health` is open. Everything else needs `marketing_manager` or `admin`.
- No database, no tables, no credentials, no platform call. All flags off.
- Routes: `GET /geo/platforms`, `POST /geo/validate`, `POST /geo/resolve` (503 `NOT_CONFIGURED` until a resolve context is supplied).

## Adapter registry
A platform adds ONE folder `src/adapters/<name>/index.ts` that exports `createAdapter(): AdsAdapter`, and edits no other file.
Folders starting with `_` or `.` are ignored. One adapter per platform. `scripts/package-lambda.mjs` turns the folder list into static requires for the bundle.

## Adding a route file
Create `src/routes/<name>.ts` exporting `create<Name>Router(deps, auth)`, add one line to `src/routes/index.ts`.
