# Service: Media Catalog

## Purpose

The searchable library of all approved media. Every asset that clears Media Guard (or is uploaded by an authenticated user) lives here. This is the source of truth for what media exists and where it has been used.

## Ingest trigger

Listens for:
- `media.guard.approved` → pull file from quarantine, move to permanent storage, create asset record
- `media.uploaded.authenticated` → pull file from staging, create asset record

## Asset metadata

Each asset gets:
- Manual tags (event name, team, season)
- AI-generated tags (AWS Rekognition: "goalkeeper", "celebration", "team huddle", etc.)
- Consent status (computed from Consent & Rights service)
- Usage history (every campaign, post, or email it has appeared in)

## API Endpoints

```
GET  /assets                    → search/filter assets
  query: ?tags=&event=&date_from=&date_to=&media_type=&consent_status=&q=

GET  /assets/:id                → get asset detail
PATCH /assets/:id               → update title, tags, description (marketing_manager+)
DELETE /assets/:id              → soft-delete (admin only)

GET  /assets/:id/usage          → list all campaigns/posts this asset appeared in
POST /assets/:id/usage          → record a usage (called by Publisher, Planner)

GET  /events                    → list events (for tagging)
POST /events                    → create event (game, practice, tournament)
```

## Search

Full-text search across title, description, and tags. Filter by:
- Media type (photo / video)
- Event
- Date range
- Consent status
- AI tags

Early implementation: PostgreSQL full-text search.
Scale path: Typesense.

## Storage

Approved assets move from quarantine/staging to permanent storage: `frys-media-library` (AWS S3).
All access via CloudFront signed URLs (time-limited); no public direct S3 access.

## CDN

Assets served through AWS CloudFront. The catalog service generates signed CloudFront URLs on request.

## Events emitted

| Event | Payload |
|-------|---------|
| `catalog.asset.created` | `{ asset_id, media_type, tags }` |
| `catalog.asset.updated` | `{ asset_id, changed_fields }` |
| `catalog.asset.deleted` | `{ asset_id }` |

## Dependencies

- Media Guard (approved events)
- Consent & Rights (consent status per asset)
- AWS Rekognition (auto-tagging)
- AWS S3 (`frys-media-library` bucket)
- AWS CloudFront (CDN)
- AWS EventBridge (event bus)

## Phase

Phase 1
