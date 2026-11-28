# Upload Portal

Mobile-first page where parents, fans and volunteers send game and practice photos and videos. No sign-in. See `docs/ui-ux.md`, section 1.

## How an upload works

The browser sends the file bytes straight to S3. The API never carries them.

1. `POST /uploads` creates a session (lazily, on the first file).
2. `POST /uploads/:id/files` registers a file and returns a signed S3 `PUT` URL.
3. The browser `PUT`s the file to that URL and shows a progress bar.
4. `POST /uploads/:id/files/:fileId/complete` checks the file arrived, then the ingest service announces it to Media Guard.

Anonymous files land in the quarantine bucket until Media Guard clears them.

## Run it

```bash
cp .env.example .env.local        # set NEXT_PUBLIC_INGEST_URL
npm run dev -w @frys/upload-portal
```

The ingest service must be running and allow this origin. S3 bucket CORS and API Gateway CORS come from `allowed_redirect_uris` in the Terraform.

## Behavior

- **Phones:** two large buttons. "Take a photo or video" opens the camera. "Choose from library" opens the gallery and allows many files.
- **Desktop:** the same buttons plus drag and drop.
- Files send one at a time. Failed files show a message and a Retry button. A full or expired session is replaced automatically once.
- HEIC and MOV files that arrive with no type are recognised by their extension.
- The page warns before closing while files are still sending.
- Light and dark mode follow the device. Tap targets are at least 48 px. Progress and results are announced to screen readers.

## Limits (checked here and on the server)

Photos up to 50 MB (JPEG, PNG, WebP, HEIC). Videos up to 2 GB (MP4, MOV, AVI). 20 files per session. A test fails if the portal and the ingest service disagree.

## Not built yet

- **Sign in with Microsoft.** Signed-in uploads skip moderation and need a bearer token in the browser (MSAL). The server side exists, the portal side does not.
- **Resumable uploads.** Each file is one request, so a dropped connection restarts that file. Multipart upload would fix this for large videos.
- **Per-person rate limiting.** Only the API-wide throttle and the 20-file session cap exist.
- **Flathead Rapids branding.** The accent color is one variable in `app/globals.css`. Add the logo and typeface.

## Not verified

Built and unit tested, but never opened in a real phone browser or run against a deployed API. Check the camera flow, HEIC photos, and a large video on a real phone before sharing the link.
