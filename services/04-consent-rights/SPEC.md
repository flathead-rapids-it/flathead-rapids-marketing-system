# Service: Consent & Rights

## Purpose

Track whether a minor player's parent or guardian has consented to their image being used, and in what contexts. Block use of an asset in paid media or public channels if consent is not on file.

## Why this matters

Flathead Rapids photographs minors. Using a minor's image in advertising without documented parental consent is a legal liability. This service is the gatekeeper between the catalog and any public use.

## Enforcement modes

The consent gate is configurable at the system level via the `consent_enforcement` setting. This allows the org to adopt the module gradually or disable it entirely if consent is managed outside this system (e.g., via paper waivers in a registration platform).

| Mode | Behavior |
|------|----------|
| `enforced` | **Default.** Assets with `blocked` or `pending` consent cannot be added to campaigns. |
| `advisory` | Warning is shown when an asset lacks consent, but the marketing manager can proceed. All overrides are logged. |
| `disabled` | Consent check is skipped entirely. The module still runs and records are still useful, but nothing is blocked. |

The setting is changed by an admin in system configuration. It applies globally across all campaigns.

## Asset-level override

When `consent_enforcement` is `enforced` or `advisory`, a marketing manager or admin can override the consent block on a specific asset. The override:

- Requires a written reason (e.g., "Verbal consent received; written form pending")
- Is logged to the audit trail: who overrode, when, reason given
- Can have an optional expiry date (e.g., 7 days); after expiry the asset reverts to blocked
- Does not alter the underlying consent record — it is a temporary use grant only

This covers the common case where a photo needs to be used urgently while paperwork catches up.

## Consent record

A consent record is per-player, per-season (or open-ended). It records which uses are permitted.

### Permitted use types

| Use type | Examples |
|----------|---------|
| `social_media_organic` | Facebook posts, Instagram, TikTok organic |
| `paid_advertising` | Meta Ads, Google Ads, TikTok Ads |
| `email` | Email newsletters, donor outreach |
| `print` | Flyers, banners, brochures |
| `website` | flatheadrapids.com |

## Consent status on assets

When an asset is added to the catalog, staff mark which players appear in it. The service computes a `consent_status` for each asset:

| Status | Meaning |
|--------|---------|
| `pending` | Players not yet identified or consent not checked |
| `cleared` | All identified players have consent for the intended use |
| `blocked` | At least one player lacks consent for the intended use |

The Campaign Planner checks consent status before allowing an asset into a campaign. The check is use-specific: an asset may be `cleared` for organic social but `blocked` for paid ads.

## API Endpoints

```
POST /consent                        → create consent record (admin/marketing_manager)
GET  /consent/:player_id             → get player's consent record
PATCH /consent/:id                   → update consent (revoke, extend, change uses)

POST /assets/:asset_id/players       → link a player to an asset (staff confirms)
GET  /assets/:asset_id/consent-status → get consent status for asset + use type
  query: ?use_type=paid_advertising

POST /assets/:asset_id/override      → grant a temporary use override
  body: { reason, expires_at? }      (marketing_manager+ only)
DELETE /assets/:asset_id/override    → revoke an active override

GET  /players                        → list all players (admin only)
POST /players                        → register a player

GET  /config                         → get current consent_enforcement setting (admin)
PATCH /config                        → update consent_enforcement setting (admin)
```

## Consent collection workflow

1. During registration, families receive a link to a digital consent form.
2. Completed forms are stored as PDFs in secure storage.
3. Staff marks consent in this service after form is received.
4. Revocation: parent emails the organization; staff updates the record immediately.

## Audit trail

Every change to a consent record is append-only logged: who changed it, when, and what changed.

## Events emitted

| Event | Payload |
|-------|---------|
| `consent.granted` | `{ player_id, uses }` |
| `consent.revoked` | `{ player_id, uses }` |
| `consent.expiring_soon` | `{ player_id, expires_at }` (30-day warning) |
| `consent.override.granted` | `{ asset_id, granted_by, reason, expires_at }` |
| `consent.override.expired` | `{ asset_id }` |

## Dependencies

- Identity service
- Media Catalog (assets reference player consent)
- AWS EventBridge (event bus)
- AWS S3 (secure document storage, private bucket for consent PDFs)

## Phase

Phase 1
