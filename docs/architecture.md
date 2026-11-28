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
| Event bus (e.g., Azure Service Bus or AWS EventBridge) | Async events: upload complete, consent updated, campaign launched |
| Webhooks | Inbound from ad platforms (Meta, Google) for performance data |
| JWT (Entra ID OIDC) | Auth on every authenticated call |

## Deployment Model

Each service is a containerized application (Docker). Early phases can run on a single host; services split out as load warrants. Recommended hosting:

- **Azure** (preferred — aligns with M365/Entra) or **AWS**
- Container orchestration: Azure Container Apps or AWS ECS Fargate
- Database: per-service (see Data Model)
- Storage: Azure Blob Storage or AWS S3 for media files
- CDN: Azure CDN or CloudFront for asset delivery

## Security Boundaries

- Media files are never publicly accessible by direct URL; all access goes through the Media Catalog service, which enforces consent checks.
- Paid media credentials (Meta token, Google Ads token, etc.) are stored in a secrets manager (Azure Key Vault or AWS Secrets Manager), never in environment variables or code.
- Anonymous uploads are stored in a quarantine bucket until Media Guard clears them.
