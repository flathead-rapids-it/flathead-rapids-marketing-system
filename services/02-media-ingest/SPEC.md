# Service: Media Ingest

## Purpose

Accept media uploads from any source — anonymous or authenticated — and hand them off to Media Guard (anonymous) or directly to Media Catalog (authenticated).

## Upload paths

### Anonymous
- No login required
- Upload via web portal or email/text-to-upload address
- File goes to quarantine storage
- `media.uploaded.anonymous` event fired → Media Guard picks it up

### Authenticated (M365)
- User signs in with Entra ID
- Upload attributed to their account
- Moderation bypassed (or run as background check only)
- `media.uploaded.authenticated` event fired → Media Catalog picks it up

## Supported sources

| Source | How it works |
|--------|-------------|
| Web portal | Drag-and-drop or file picker; TUS protocol for resumable large uploads |
| Mobile web | Same portal, responsive |
| Email | Dedicated ingest address (e.g., `photos@flatheadrapids.com`); attachments extracted |
| SMS/MMS | Twilio webhook; MMS attachments extracted |

## Accepted file types

- Images: JPEG, PNG, HEIC, WebP (max 50 MB)
- Video: MP4, MOV, AVI (max 2 GB)

## Deduplication

SHA-256 checksum on ingest. If a matching checksum exists in Catalog, the upload is flagged as a duplicate and the uploader is notified.

## API Endpoints

```
POST /uploads                  → initiate upload session, return session ID + TUS endpoint
GET  /uploads/:id              → get upload session status
POST /uploads/email-ingest     → webhook for inbound email (internal)
POST /uploads/sms-ingest       → webhook for Twilio MMS (internal)
GET  /uploads/:id/files        → list files in a session
```

## Events emitted

| Event | Payload |
|-------|---------|
| `media.uploaded.anonymous` | `{ file_id, session_id, storage_key }` |
| `media.uploaded.authenticated` | `{ file_id, session_id, storage_key, user_id }` |

## Storage

Quarantine bucket: `frys-media-quarantine` (Azure Blob or S3)
Authenticated uploads land directly in: `frys-media-staging`

## Dependencies

- Identity service (JWT validation for authenticated path)
- Azure Blob Storage / S3
- Event bus (Azure Service Bus / EventBridge)
- Twilio (SMS ingest)
- Email provider (M365 ingest mailbox)

## Phase

Phase 1
