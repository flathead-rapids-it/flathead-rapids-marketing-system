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

Photos only. When an upload is confirmed (`POST /uploads/:id/files/:fileId/complete`) the server reads the file from S3 and computes its SHA-256 (never taken from the browser).

- Same bytes as an active Library photo, or a file waiting in Moderation: no event, no second asset. The uploader sees "already have it" (`already_have: true`).
- Same bytes as a file rejected automatically (no person reviewed it): no event, and the answer says `rejected_before: true`. A rejection by a person never blocks a later upload. A failed lookup is logged and the upload goes on as new. The Library photo id is not sent to the uploader.
- A photo deleted from the Library does not match, so it can be uploaded again.
- The hash is stored on `uploaded_files`, `moderation_results` and `media_assets`. Nothing is deleted for a duplicate.
- Not done: videos (up to 2 GB, too slow for the request) and email/SMS files (hashed later by the guard, so a copy can still reach Moderation).
- Same picture at another size or quality is handled in the Asset Studio (near-duplicate step), not here.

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

Quarantine bucket: `frys-media-quarantine` (AWS S3)
Authenticated uploads land directly in: `frys-media-staging` (AWS S3)

## Dependencies

- Identity service (JWT validation for authenticated path)
- AWS S3 (quarantine + staging buckets)
- AWS EventBridge (event bus)
- Twilio (SMS ingest)
- Email provider (M365 ingest mailbox)

## Phase

Phase 1
