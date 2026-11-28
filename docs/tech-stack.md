# Tech Stack

## Guiding constraints

- Auth uses Microsoft Entra ID (M365) — the **only** Azure service in this stack
- Everything else runs on **AWS** — serverless-first to minimize idle cost
- Non-profit budget → prefer managed services and open-source where cost is a factor
- Small team → prefer simple, well-documented stacks over cutting-edge

---

## Recommended Stack

### Runtime & APIs

| Layer | Choice | Rationale |
|-------|--------|-----------|
| API services | **Node.js (TypeScript)** or **Python (FastAPI)** | Both have strong ecosystem support; FastAPI is faster to spec; Node suits event-heavy services |
| API style | **REST (OpenAPI 3.1)** | Simple, well-understood, easy to mock and document |
| Auth middleware | **Microsoft Entra ID (OIDC/JWT)** | Only Azure service; native M365 SSO; validate JWT in every service |

### Data

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Primary DB | **PostgreSQL on Supabase** (early) → **AWS RDS Aurora Serverless v2** (at scale) | Supabase Free for testing, Supabase Pro ($25/month) for real data (no pausing, daily backups). Aurora would need a VPC and NAT for the Lambdas, so move only if that is worth it. |
| Media storage | **AWS S3** | Cheap, durable, CDN-ready; two buckets: quarantine + library |
| CDN | **AWS CloudFront** | Serves assets fast; signed URLs enforce consent-gated access |
| Search/tagging | **PostgreSQL full-text** (early) → **Typesense on EC2** (at scale) | Avoid Elasticsearch cost; Typesense is lightweight |
| Event bus | **AWS EventBridge** | Serverless, pay-per-event, no idle cost; integrates with Lambda natively |
| Secrets | **AWS Secrets Manager** | Stores ad platform tokens; IAM-native access control |

### Media & AI

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Content moderation | **AWS Rekognition** | Detects explicit/violent content; pay-per-image; no idle cost |
| AI tagging | **AWS Rekognition** (labels, faces) | Same service covers auto-tagging; one integration |
| Video processing | **AWS Lambda + FFmpeg layer** (short clips) → **AWS Elemental MediaConvert** (long video) | Lambda handles thumbnails and short trims for free; MediaConvert for full transcodes |
| Asset production | **Sharp** (Node.js) for image resize + overlay | No external dependency; runs in Lambda; Canva API as optional add-on |

### Campaign & Publishing

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Meta (FB + IG) | **Meta Marketing API** | Official; supports ads + organic posts |
| Google / YouTube | **Google Ads API** + **YouTube Data API v3** | Separate APIs; both use OAuth 2.0 |
| Amazon Ads | **Amazon Ads API** | DSP + Sponsored Ads |
| TikTok | **TikTok Marketing API** | Ads + organic via Business Account |
| Email | **Amazon SES** | Extremely cheap ($0.10/1,000 emails); already in AWS; M365 as fallback for small sends |
| SMS | **Amazon SNS** or **Twilio** | SNS is cheaper at scale; Twilio has better delivery reporting |

### Frontend (Marketing Manager UI)

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Framework | **Next.js (React)** | SSR + API routes; well-known |
| Hosting | **AWS Amplify** or **Vercel** | Amplify stays in AWS; Vercel is simpler for Next.js |
| Auth | **NextAuth.js** with Entra provider | Drop-in M365 SSO |
| UI components | **Tailwind CSS** + **shadcn/ui** | Fast, accessible, free |
| Upload | **TUS protocol** → direct-to-S3 multipart | Client uploads directly to S3; no bandwidth cost through the API server |

### Infrastructure

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Compute | **AWS Lambda** (event-driven services) + **AWS ECS Fargate** (long-running services) | Lambda for Guard, Notifications, Publisher, Analytics pulls; Fargate for Catalog, Planner, Identity adapter |
| Scale-to-zero | Lambda scales to zero by default; Fargate with auto-scaling min=0 | No idle compute cost |
| IaC | **Terraform** | AWS-native and cloud-agnostic; large community |
| CI/CD | **GitHub Actions** | Repo already on GitHub; deploys to AWS via OIDC (no stored keys) |
| Monitoring | **AWS CloudWatch** + **AWS X-Ray** | Traces, logs, alerts per service; native Lambda integration |
| API Gateway | **AWS API Gateway** | Routes HTTP requests to Lambda functions; handles throttling, auth |

---

## Serverless fit by service

| Service | Compute | Why |
|---------|---------|-----|
| Media Ingest | Lambda (HTTP via API Gateway) | Burst traffic on game days; zero idle |
| Media Guard | Lambda (EventBridge trigger) | Runs only when an upload arrives |
| Consent & Rights | Fargate (scale-to-zero) | Low traffic; needs persistent process for override expiry checks |
| Media Catalog | Fargate (scale-to-zero) | Stateful search; benefits from warm container |
| Asset Studio | Lambda (EventBridge trigger) | Runs only when variant is requested |
| Campaign Planner | Fargate (scale-to-zero) | Low write frequency; long-running approval state |
| Channel Publisher | Lambda (EventBridge + timer) | Fires on campaign activation and scheduled post times |
| Notifications | Lambda (EventBridge trigger) | Pure event-driven; ideal Lambda fit |
| Analytics | Lambda (timer + webhook receiver) | Scheduled API pulls + inbound webhooks |
| Identity adapter | Fargate (scale-to-zero) | Thin JWT validation layer; low traffic |

---

## What to defer

- A dedicated search engine — PostgreSQL full-text covers early catalog needs
- AWS Elemental MediaConvert — use Lambda + FFmpeg layer until video volume warrants it
- A data warehouse (Redshift, Snowflake) — start with PostgreSQL; migrate when reporting outgrows it
- Amazon SNS for SMS — start with Twilio for better delivery visibility; switch when volume makes cost matter
