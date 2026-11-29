# Build Roadmap

## Phasing logic

Each phase delivers something usable on its own. Later phases depend on earlier ones but don't break them. Paid media is always after free media — lower risk, lower cost to validate the system.

---

## Phase 1 — Foundation (Weeks 1–6)

**Goal:** Volunteers can upload media. Staff can search and use it. Legal baseline is in place.

| Service | What gets built |
|---------|----------------|
| Identity & Roles | Entra ID integration, role assignments, JWT middleware shared library |
| Media Ingest | Web upload portal (anonymous + M365 auth), email/text-to-upload, dedup |
| Media Guard | AI content moderation on anonymous uploads, quarantine queue, manual review UI |
| Consent & Rights | Consent record entry, player registry, waiver PDF storage, consent status on assets |
| Media Catalog | Upload → catalog pipeline, search, manual tagging, usage history |

**Deliverable:** Marketing manager can receive photos from any parent, review for consent, search the library, and pull assets for manual use.

---

## Phase 2 — Free Media Campaigns (Weeks 7–12)

**Goal:** Launch organic social campaigns from within the system.

**First slice (in progress):** Asset Studio (JPEG variants, smart crop), Campaign Planner (draft, approval, post now), Channel Publisher (Facebook Page and Instagram, images only, dry run by default, post history). Not in the slice: Notifications, YouTube, scheduling, video, active/paused/complete states.

| Service | What gets built |
|---------|----------------|
| Asset Studio | Platform-sized variants, logo overlay, basic templates |
| Campaign Planner | Campaign creation (objective, dates, audience), approval workflow |
| Channel Publisher | Organic posts to Meta (FB + IG), YouTube; scheduled posting |
| Notifications | Campaign approval alerts, post-published confirmations (via M365 email) |

**Deliverable:** Marketing manager creates a campaign for recreational registration, picks assets from the catalog, schedules posts to Facebook and Instagram, and sees what posted when.

---

## Phase 3 — Paid Media (Weeks 13–20)

**Goal:** Run paid ads on Meta and Google. Close the measurement loop.

| Service | What gets built |
|---------|----------------|
| Campaign Planner | Budget input, paid vs. free toggle, audience targeting per platform |
| Channel Publisher | Meta Ads API, Google Ads API, ad set/creative management |
| Analytics & Reporting | Platform webhook ingestion, impressions/clicks/spend dashboard, goal progress |

**Deliverable:** Marketing manager runs a paid campaign for the Great Fish Challenge donation drive with a defined budget, sees spend pacing, and tracks donations attributed to the campaign.

---

## Phase 4 — Expand Channels (Weeks 21–26)

**Goal:** Add remaining channels and direct outreach.

| Service | What gets built |
|---------|----------------|
| Channel Publisher | TikTok (organic + ads), Amazon Ads, YouTube Ads |
| Channel Publisher | Email campaigns (M365 / SendGrid), SMS campaigns (Twilio) |
| Analytics & Reporting | Per-channel comparison, asset performance scores, best-performing asset surfacing |

**Deliverable:** Full channel coverage. Email/SMS for direct registration drives and donor outreach. Cross-channel attribution.

---

## Phase 5 — Intelligence & Automation (Weeks 27+)

**Goal:** Reduce manual work; surface insights.

- AI-suggested assets for a campaign objective (based on past performance)
- Auto-resize and template-match new uploads
- Budget reallocation suggestions based on pacing
- Consent expiry alerts and renewal workflow
- Donor/registrant CRM integration (future)

---

## Decision gates between phases

| Gate | Question |
|------|----------|
| Phase 1 → 2 | Is the catalog populated and consent records in place? |
| Phase 2 → 3 | Did organic campaigns run without issues? Ad spend requires higher confidence. |
| Phase 3 → 4 | Is attribution working? Don't add channels until you can measure them. |

---

## Infrastructure cost by phase

Estimates assume AWS us-east-2, light non-profit usage patterns (not a high-traffic commercial app). Ad spend is separate — these are system operating costs only.

### Phase 1 — Foundation

| Service | AWS resource | Est. monthly cost |
|---------|-------------|------------------|
| Media Ingest | Lambda (HTTP) + API Gateway | ~$0–2 |
| Media Guard | Lambda (EventBridge trigger) + Rekognition | ~$1–5 (per 1,000 images: $0.001 Rekognition + Lambda near-free) |
| Consent & Rights | Lambda (HTTP) + API Gateway | ~$0–1 |
| Media Catalog | Lambda (HTTP + EventBridge) | ~$0–2 |
| Identity adapter | Lambda (HTTP) + API Gateway | ~$0–1 |
| Database | Aurora DSQL (serverless, pay per use, no network setup) | ~$0–5 |
| S3 storage | 50 GB media (photos + video) | ~$1–2 |
| CloudFront | 10 GB egress/month | ~$1 |
| Notifications | Lambda (EventBridge trigger) | ~$0 |
| **Phase 1 total, testing** | | **~$5–20/month** |

### Phase 2 — Free Media Campaigns

Adds Asset Studio and Channel Publisher (organic only).

| Added resource | Est. monthly cost |
|---------------|------------------|
| Asset Studio | Lambda + FFmpeg layer + MediaConvert (minimal use) | ~$1–5 |
| Campaign Planner | Lambda (HTTP) + API Gateway | ~$0–1 |
| Channel Publisher | Lambda (timer + EventBridge) | ~$0–1 |
| S3 growth (variants) | +20 GB | ~$0.50 |
| **Phase 2 added** | | **~$3–10/month** |
| **Running total** | | **~$8–30/month** |

### Phase 3 — Paid Media + Analytics

Adds Analytics service and heavier API polling from ad platforms.

| Added resource | Est. monthly cost |
|---------------|------------------|
| Analytics | Lambda (timer polls + webhook receiver) | ~$1–3 |
| Aurora DSQL | Same cluster. Cost grows with use, not with size of server. | ~$0–5 more |
| S3 + CloudFront growth | More variants, more served assets | ~$2–5 |
| AWS Secrets Manager | Ad platform tokens (~10 secrets) | ~$0.50 |
| **Phase 3 added** | | **~$3–8/month** |
| **Running total** | | **~$11–38/month** |

### Phase 4 — Full Channel Coverage

Adds Amazon SES for email and Twilio for SMS (variable with send volume).

| Added resource | Est. monthly cost |
|---------------|------------------|
| Amazon SES | 10,000 emails/month | ~$1 |
| Twilio SMS | 500 SMS/month at $0.0079 | ~$4 |
| TikTok + Amazon Ads publisher | Lambda additions | ~$0–1 |
| **Phase 4 added** | | **~$5–6/month** |
| **Running total** | | **~$16–44/month** |

### Phase 5 — Intelligence & Automation

Cost depends on AI usage volume; hard to predict without Phase 1–4 usage data.

| Potential added resource | Est. range |
|--------------------------|-----------|
| Rekognition (increased tagging volume) | +$2–10 |
| Aurora DSQL (heavier reporting queries) | +$2–10 |
| Lambda (more automation functions) | +$1–5 |
| **Phase 5 added** | **~$18–45/month** |
| **Running total** | **~$34–89/month** |

---

### Cost notes

- **Ad spend is not included.** These are infrastructure costs only. Campaign budgets (Meta Ads, Google Ads, etc.) are separate and controlled entirely by the marketing manager per campaign.
- **Database:** Aurora DSQL, billed per use with a monthly free allowance. It has no server to size, so there is no "upgrade the database" step. Before real data, add per-service database roles and AWS Backup (see `docs/database.md`). Keep a separate cluster for testing so test data never mixes with real records.
- **The biggest cost driver** is media storage and egress, not compute. Keep video files compressed on ingest; serve thumbnails by default and full-res only on explicit request.
- **AWS non-profit credits**: AWS offers credits to qualifying 501(c)(3) organizations through the [AWS Imagine Grant](https://aws.amazon.com/government-education/nonprofits/aws-imagine-grant-program/) and [TechSoup](https://www.techsoup.org/amazon-web-services). These can cover Phase 1–3 costs entirely.

