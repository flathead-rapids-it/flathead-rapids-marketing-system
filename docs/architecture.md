# Architecture Overview

## Principles

- **Service-oriented**: each service owns its data, exposes a versioned REST/GraphQL API, and can be deployed independently.
- **Event-driven integration**: services communicate via events (e.g., `media.uploaded`, `consent.granted`, `campaign.approved`) so no service is hard-coupled to another.
- **Auth at the edge**: every authenticated request carries an Entra ID JWT. Services validate the token; they never store credentials.
- **Anonymous-first ingest**: media upload works without auth; auth unlocks additional capabilities (bypass moderation, attribution, elevated upload limits).

## Service Dependency Graph

```
Microsoft Entra ID (M365)
         │
         ▼
  Identity & Roles ──────────────────────────────────┐
         │                                           │
         ▼                                           ▼
  Media Ingest ──► Media Guard ──► Media Catalog   Notifications
         │                              │
         ▼                              ▼
  Consent & Rights ──────────► Asset Studio
                                        │
                                        ▼
                              Campaign Planner
                                        │
                                        ▼
                              Channel Publisher
                                        │
                              ┌─────────┴──────────┐
                              ▼                    ▼
                       Paid Channels          Free Channels
                   (Meta, Google, Amazon,   (Organic social,
                       TikTok Ads)           Email, SMS)
                              │
                              ▼
                     Analytics & Reporting
                              │
                              └──► feeds back to Campaign Planner
```

## Communication Patterns

| Pattern | Used for |
|---------|----------|
| REST API (HTTPS/JSON) | All synchronous service-to-service calls |
| AWS EventBridge | Async events: upload complete, consent updated, campaign launched |
| Webhooks | Inbound from ad platforms (Meta, Google) for performance data |
| JWT (Entra ID OIDC) | Auth on every authenticated call |

## Deployment Model

Serverless-first on AWS. Microsoft Entra ID (Azure) is the only non-AWS dependency.

- **Event-driven services** (Media Guard, Notifications, Channel Publisher, Analytics): AWS Lambda
- **Long-running services** (Media Catalog, Campaign Planner, Identity adapter): AWS ECS Fargate with scale-to-zero
- **Database**: Amazon Aurora DSQL, reached over TLS with IAM sign-in (no database password)
- **Media storage**: AWS S3 (two buckets: quarantine + library)
- **CDN**: AWS CloudFront with signed URLs
- **Secrets**: AWS Secrets Manager
- **IaC**: Terraform

## Security Boundaries

- Media files are never publicly accessible by direct URL; all access goes through the Media Catalog service, which enforces consent checks.
- Paid media credentials (Meta token, Google Ads token, etc.) are stored in AWS Secrets Manager, never in environment variables or code.
- Anonymous uploads are stored in the S3 quarantine bucket until Media Guard clears them.
- GitHub Actions deploys to AWS via OIDC federation — no long-lived AWS keys stored in the repo.
