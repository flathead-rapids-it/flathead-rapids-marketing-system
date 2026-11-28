# Service: Campaign Planner

## Purpose

Where the marketing manager defines what they want to accomplish, how much they want to spend, and which assets to use. The campaign record is the shared context that Campaign Publisher, Analytics, and Notifications all reference.

## Campaign objectives

| Objective key | Example campaign |
|--------------|-----------------|
| `competitive_registration` | Drive signups for competitive program assessments |
| `rec_registration` | Drive signups for recreational season |
| `tournament_indoor` | Drive entries for indoor tournament |
| `tournament_outdoor` | Drive entries for outdoor tournament |
| `donation` | Great Fish Challenge, general fundraising |
| `awareness` | General brand / community awareness |

## Campaign lifecycle

```
draft → pending_approval → approved → active → paused → complete
                                              ↑
                                        (can re-activate)
```

Approval is required before a campaign can go active. The approver is any user with `marketing_manager` or `admin` role (or a specific designated approver — configurable).

## Media type options

| Setting | Meaning |
|---------|---------|
| `free` | Organic social posts only; no ad spend |
| `paid` | Paid ads only |
| `both` | Organic + paid, may have different assets per channel |

## Budget

- Total budget (USD) entered at campaign creation
- Allocated per channel (optional; default = evenly distributed)
- Budget pacing checked daily; alert fired if spend > 110% of daily pace

## Audience targeting

Stored as a JSON blob per campaign. Structure:

```json
{
  "age_range": { "min": 25, "max": 55 },
  "geography": ["Flathead County, MT", "Kalispell, MT"],
  "interests": ["youth sports", "soccer", "family activities"],
  "custom_audiences": ["past_registrants", "past_donors"]
}
```

Each channel's publisher translates this into platform-specific targeting parameters.

## Asset selection

Marketing manager picks assets from the catalog. The system:
1. Checks the `consent_enforcement` setting from the Consent & Rights service
2. If `enforced`: filters out assets with `blocked` consent for the campaign's use type; they cannot be added
3. If `advisory`: shows a warning on assets with `blocked` or `pending` consent; manager can proceed and the override is logged
4. If `disabled`: no consent filtering applied
5. Flags assets that need a variant created for the target platforms
6. Calls Asset Studio to generate missing variants

## API Endpoints

```
POST /campaigns                      → create campaign
GET  /campaigns                      → list campaigns (filter by status, objective)
GET  /campaigns/:id                  → get campaign detail
PATCH /campaigns/:id                 → update campaign
DELETE /campaigns/:id                → delete draft campaign

POST /campaigns/:id/submit           → submit for approval
POST /campaigns/:id/approve          → approve (marketing_manager+)
POST /campaigns/:id/reject           → reject with reason
POST /campaigns/:id/activate         → activate approved campaign
POST /campaigns/:id/pause            → pause active campaign
POST /campaigns/:id/complete         → mark complete

POST /campaigns/:id/assets           → add asset to campaign
DELETE /campaigns/:id/assets/:vid    → remove asset variant from campaign
GET  /campaigns/:id/assets           → list assets in campaign
```

## Events emitted

| Event | Payload |
|-------|---------|
| `campaign.submitted` | `{ campaign_id, submitted_by }` |
| `campaign.approved` | `{ campaign_id, approved_by }` |
| `campaign.activated` | `{ campaign_id }` |
| `campaign.paused` | `{ campaign_id }` |
| `campaign.completed` | `{ campaign_id }` |
| `campaign.budget.pacing_alert` | `{ campaign_id, pct_spent, pct_elapsed }` |

## Dependencies

- Identity service
- Media Catalog (asset search, consent check)
- Consent & Rights (consent status per asset + use type)
- Asset Studio (variant generation)
- Event bus
- Notifications (approval flow)

## Phase

Phase 2 (free campaigns), Phase 3 (paid)
