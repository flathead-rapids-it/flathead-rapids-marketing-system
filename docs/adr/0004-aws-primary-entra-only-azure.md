# ADR 0004: AWS as Primary Cloud; Microsoft Entra ID as the Only Azure Service

**Date:** 2026-11-27
**Status:** Accepted

## Context

The organization uses Microsoft 365, which provides Microsoft Entra ID for identity. An earlier draft of the architecture defaulted to Azure-native services (Azure Service Bus, Azure Blob, Azure Container Apps, Azure AI) because Entra lives in Azure. The organization's preference is AWS for all infrastructure.

## Decision

- **Microsoft Entra ID** is used exclusively for authentication (OIDC/JWT). It is the only Azure service in the stack.
- All other infrastructure runs on **AWS**: compute (Lambda; ECS Fargate at first, replaced by Lambda in ADR 0005), storage (S3), CDN (CloudFront), event bus (EventBridge), secrets (Secrets Manager), database (Aurora Serverless), AI/ML (Rekognition), email (SES).
- Entra ID and AWS are connected only via JWT validation — services receive an Entra-issued JWT and validate it using Entra's public JWKS endpoint. No Azure SDK or Azure network dependency is introduced into the AWS services.

## Consequences

**Good:**
- Single cloud vendor for all infrastructure simplifies billing, IAM, and operations
- AWS serverless services (Lambda, EventBridge) have excellent cost profiles for low-volume non-profit workloads
- AWS Rekognition replaces Azure AI Content Safety and Azure AI Vision — one less vendor
- Amazon SES replaces SendGrid for bulk email at a fraction of the cost
- No Azure subscription needed beyond the M365 tenant the org already has

**Bad:**
- Entra ID JWT validation in AWS Lambda requires fetching Entra's JWKS endpoint at cold start — add caching to avoid latency
- If the org ever moves off M365, Entra is replaced; but that is an Identity service change only, not an infrastructure change

## Mitigation

- Cache Entra JWKS keys in-memory with a 1-hour TTL in the auth middleware
- Publish `auth-middleware` as an internal npm/PyPI package so all services get the same validated implementation
