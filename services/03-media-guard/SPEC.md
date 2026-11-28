# Service: Media Guard

## Purpose

Automatically screen anonymous uploads for inappropriate content before they enter the catalog. Protect the organization from offensive or harmful media appearing in a youth-focused system.

## Trigger

Listens for `media.uploaded.anonymous` events from Media Ingest.

## Moderation checks

| Check | Tool | Threshold |
|-------|------|-----------|
| Explicit / adult content | AWS Rekognition | Reject if confidence > 50% |
| Violence | AWS Rekognition | Reject if confidence > 40% |
| Hate symbols / disturbing | AWS Rekognition | Reject if confidence > 40% |
| Video: frame sampling | Extract 1 frame/5s, run image checks on each | Any frame rejection = video rejected |

## Verdicts

| Verdict | Meaning | Action |
|---------|---------|--------|
| `approved` | All checks passed | Fire `media.guard.approved` → Catalog picks up |
| `rejected` | Check exceeded threshold | Fire `media.guard.rejected`; uploader notified; file deleted from quarantine |
| `manual_review` | Borderline score (0.3–0.5 for explicit) | Added to review queue; marketing manager reviews in UI |

## Manual review UI

A simple dashboard page (part of the main admin UI) showing queued items. Reviewer sees the media, the AI scores, and can approve or reject with one click.

## API Endpoints

```
GET  /moderation/queue            → list items pending manual review (auth: marketing_manager+)
GET  /moderation/queue/:id        → get item detail + AI scores
POST /moderation/queue/:id/approve → approve a queued item
POST /moderation/queue/:id/reject  → reject a queued item
GET  /moderation/results/:file_id  → get moderation result for a file
```

## Events emitted

| Event | Payload |
|-------|---------|
| `media.guard.approved` | `{ file_id, scores }` |
| `media.guard.rejected` | `{ file_id, scores, reason }` |
| `media.guard.manual_review` | `{ file_id, scores }` |

## Dependencies

- AWS Rekognition (content moderation)
- AWS EventBridge (event bus)
- Media Ingest (source of files)
- Identity service (reviewer auth)

## Phase

Phase 1
