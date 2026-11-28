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

## Microsoft sign-in (optional)

Parents never need it. Team members can sign in so their files skip screening and go straight to the team library.

- A quiet "Sign in with Microsoft" link sits under the heading. It is hidden unless the two `NEXT_PUBLIC_ENTRA_*` values are set.
- Sign-in uses a full-page redirect (pop-ups fail on phones) and returns to the same page. People stay signed in after closing the browser.
- **Being in our Microsoft tenant is not enough.** The account must hold an app role (`volunteer`, `marketing_manager` or `admin`). Without one, files are screened like the public's, and the page says why.
- If a sign-in expires mid-upload, the page does not redirect (that would lose the files). It carries on anonymously, and the person can sign in again.

### One-time Entra setup (needs a Microsoft 365 admin)

1. Entra admin center, App registrations, New registration. Name it `FRYS Marketing`. Single tenant.
2. Expose an API. Set the Application ID URI to `api://<client id>`. Add a scope named `access_as_user`.
3. In the Manifest, set `requestedAccessTokenVersion` to `2` (under `api`). The services check for v2 tokens whose audience is the client ID.
4. Authentication, Add a platform, Single-page application. Redirect URIs: `http://localhost:3000` and the live portal URL. These must also be in `allowed_redirect_uris` in the Terraform.
5. App roles. Create three roles with these exact values: `volunteer`, `marketing_manager`, `admin`. Allowed member types: Users/Groups.
6. Enterprise applications, Users and groups. Assign people or groups to a role.
7. Put the tenant ID and client ID in this app's `.env.local`, and in the Terraform as `entra_tenant_id` and `entra_client_id`.

### Check your sign-in setup

With the Entra values in `.env.local`, run `npm run dev -w @frys/upload-portal` and open `http://localhost:3000/debug`. Sign in. The page runs eight checks on the sign-in (token version, audience, tenant, user ID, scope, team role, expiry) and says how to fix each failure. "Ask the ingest API" then asks the real service what it makes of you, which needs the ingest service and a database running. The page does not exist in production builds, and it never shows the token itself.

## Not built yet

- **Resumable uploads.** Each file is one request, so a dropped connection restarts that file. Multipart upload would fix this for large videos.
- **Per-person rate limiting.** Only the API-wide throttle and the 20-file session cap exist.
- **Flathead Rapids branding.** The accent color is one variable in `app/globals.css`. Add the logo and typeface.

## Not verified

Built and unit tested, but never opened in a real phone browser or run against a deployed API. Check the camera flow, HEIC photos, and a large video on a real phone before sharing the link.

The Microsoft sign-in flow has never run against a real tenant. The config, the token header, and the server-side role rule are tested. The MSAL redirect itself is not. After the Entra setup above, test sign-in and sign-out on a phone and a desktop, once as a user with a role and once without.
