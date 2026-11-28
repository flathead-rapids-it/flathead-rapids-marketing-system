# Tech Stack

## Guiding constraints

- Organization uses Microsoft 365 → prefer Azure-native where it reduces friction
- Non-profit budget → prefer managed services over self-hosted, and open-source where cost is a factor
- Small team → prefer simple, well-documented stacks over cutting-edge

---

## Recommended Stack

### Runtime & APIs

| Layer | Choice | Rationale |
|-------|--------|-----------|
| API services | **Node.js (TypeScript)** or **Python (FastAPI)** | Both have strong ecosystem support; FastAPI is faster to spec; Node suits event-heavy services |
| API style | **REST (OpenAPI 3.1)** | Simple, well-understood, easy to mock and document |
| Auth middleware | **Microsoft Entra ID (OIDC/JWT)** | Native M365 integration; `@azure/identity` SDK |

### Data

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Primary DB | **PostgreSQL** (via Azure Database for PostgreSQL or Supabase) | Relational, strong JSON support, proven |
| Media storage | **Azure Blob Storage** or **AWS S3** | Cheap, durable, CDN-ready |
| CDN | **Azure CDN** or **CloudFront** | Serve assets fast; signed URLs for access control |
| Search/tagging | **PostgreSQL full-text** (early) → **Typesense** (at scale) | Avoid Elasticsearch cost early on |
| Event bus | **Azure Service Bus** | Fits Azure footprint; dead-letter queue built in |
| Secrets | **Azure Key Vault** | Stores ad platform tokens; Entra-native access |

### Media & AI

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Content moderation | **Azure AI Content Safety** | Low cost, REST API, good for image+video |
| AI tagging | **Azure AI Vision** (faces, scenes) | Auto-tag photos with subjects, actions |
| Video processing | **Azure Media Services** or **FFmpeg on container** | Thumbnails, clip trimming, transcoding |
| Asset production | **Sharp** (Node.js) for image resize + overlay | No external dependency; Canva API as optional add-on |

### Campaign & Publishing

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Meta (FB + IG) | **Meta Marketing API** | Official; supports ads + organic posts |
| Google / YouTube | **Google Ads API** + **YouTube Data API v3** | Separate APIs; both use OAuth 2.0 |
| Amazon Ads | **Amazon Ads API** | DSP + Sponsored Ads |
| TikTok | **TikTok Marketing API** | Ads + organic via Business Account |
| Email | **Microsoft 365 / Exchange** or **SendGrid** | M365 fits org stack; SendGrid for bulk |
| SMS | **Twilio** | Simple, reliable, pay-per-message |

### Frontend (Marketing Manager UI)

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Framework | **Next.js (React)** | SSR + API routes; well-known |
| Auth | **NextAuth.js** with Entra provider | Drop-in M365 SSO |
| UI components | **Tailwind CSS** + **shadcn/ui** | Fast, accessible, free |
| Upload | **TUS protocol** (resumable uploads) | Handles large video files reliably |

### Infrastructure

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Containers | **Docker** | Each service is a container |
| Orchestration | **Azure Container Apps** | Serverless containers; auto-scales to zero |
| IaC | **Bicep** (Azure) or **Terraform** | Bicep is Azure-native; Terraform if multi-cloud |
| CI/CD | **GitHub Actions** | Repo already on GitHub |
| Monitoring | **Azure Monitor** + **Application Insights** | Traces, logs, alerts per service |

---

## What to defer

- A dedicated search engine (Elasticsearch/Algolia) — PostgreSQL covers early needs
- A data warehouse (Snowflake, BigQuery) — start with Postgres; migrate when reporting gets complex
- Self-hosted video transcoding at scale — use Azure Media Services until cost justifies otherwise
