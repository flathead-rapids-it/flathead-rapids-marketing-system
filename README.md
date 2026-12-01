# Flathead Rapids Youth Soccer — Marketing System

A service-oriented marketing platform for Flathead Rapids Youth Soccer. Each service runs independently and exposes an API; they compose into a full closed-loop marketing system.

## Services

| # | Service | Purpose |
|---|---------|---------|
| 1 | [Identity & Roles](./services/01-identity/SPEC.md) | M365/Entra SSO, role management |
| 2 | [Media Ingest](./services/02-media-ingest/SPEC.md) | Anonymous + authenticated upload |
| 3 | [Media Guard](./services/03-media-guard/SPEC.md) | AI content moderation |
| 4 | [Consent & Rights](./services/04-consent-rights/SPEC.md) | Minor photo consent, audit trail |
| 5 | [Media Catalog](./services/05-media-catalog/SPEC.md) | Search, tagging, usage history |
| 6 | [Asset Studio](./services/06-asset-studio/SPEC.md) | Resize, overlay, template production |
| 7 | [Campaign Planner](./services/07-campaign-planner/SPEC.md) | Objectives, budget, audience |
| 8 | [Channel Publisher](./services/08-channel-publisher/SPEC.md) | Meta, Google, YouTube, TikTok, Amazon, Email/SMS |
| 9 | [Notifications](./services/09-notifications/SPEC.md) | Alerts via M365/email |
| 10 | [Analytics & Reporting](./services/10-analytics/SPEC.md) | Closed-loop measurement |

## Docs

- [Architecture Overview](./docs/architecture.md)
- [Data Model](./docs/data-model.md)
- [Tech Stack](./docs/tech-stack.md)
- [UI/UX Spec](./docs/ui-ux.md)
- [Build Roadmap](./docs/roadmap.md)
- [ADRs](./docs/adr/) — Architecture Decision Records

## Quick Start

Each service has its own `README.md` and `SPEC.md`. Start with Identity, then Media Ingest + Consent, before touching Campaign or Publisher services.

### Live preview (portals on this computer)

```
npm run preview:marketing   # http://localhost:3010
npm run preview:upload      # http://localhost:3000
```

Needs `gh` signed in. Each script reads the staging values with `gh variable list --env staging`, writes the app's git-ignored `.env.local`, and starts `next dev`. Stop with Ctrl+C. Edits show at once.

It uses the LIVE staging APIs. Uploads, reviews, campaigns and posts change real data, and a real post goes to the real Facebook Page and Instagram. Sign-in needs `http://localhost:3010` and `http://localhost:3000` as redirect URIs in the Entra app.

## Organization

**Flathead Rapids Youth Soccer** · flathead-rapids-it
