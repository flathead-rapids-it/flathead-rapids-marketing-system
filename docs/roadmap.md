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
