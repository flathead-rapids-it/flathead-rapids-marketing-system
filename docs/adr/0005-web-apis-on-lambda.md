# ADR 0005: Run the web APIs on Lambda, not containers

**Status:** Accepted, 2026-11-29

## Context

The five Phase 1 services first ran as ECS Fargate containers behind API Gateway (VPC link, Cloud Map). Fargate bills every second a task runs, busy or idle: about $12.65 a month per service, so about $63 for all five. Traffic is a few uploads a day, with bursts on game days.

## Decision

Each service's Express app runs on AWS Lambda behind the same HTTP API.

- `packages/lambda-http` wraps the app with `serverless-http`, strips `/<service>/v1`, and loads secrets from Secrets Manager at start-up.
- Each service has `src/app.ts` (the app), `src/index.ts` (local server) and `src/api.ts` (Lambda entry).
- The containers, image repos, VPC link and service discovery were removed.

## Consequences

- Idle cost for compute is $0. The first 1 million requests a month are free.
- The first request after a quiet spell is about 1 second slower (cold start).
- A request must finish within 29 seconds (API Gateway limit). Large files already go straight to S3, so the APIs never carry file bytes.
- Locally, services still run with `npm run dev`.
