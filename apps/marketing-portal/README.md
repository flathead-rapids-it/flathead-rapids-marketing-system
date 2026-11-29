# Marketing portal

For the marketing team: review uploads the AI flagged, and browse the media library.
Hosted at `marketing.flatheadrapids.com` as static files (S3 + CloudFront).

Only people with the **Marketing Manager** or **Admin** app role can use it. The API checks the role on every call.

## Run locally

```bash
cp .env.example .env.local   # fill in NEXT_PUBLIC_API_URL and the Entra IDs
npm run dev -w @frys/marketing-portal   # http://localhost:3010
```

`NEXT_PUBLIC_API_URL` is the API base address (for staging, the `api_url` Terraform output). The services are reached at `<api>/<service>/v1`, so point it at the deployed API rather than a single local service. The API must allow `http://localhost:3010` (Terraform `allowed_redirect_uris`), and the Entra app needs `http://localhost:3010` as a Single-page application redirect URI.

## Screens

| Screen | What |
|---|---|
| Moderation | Flagged uploads. Desktop: list left, file right. Keys: ↑ ↓ / J K move, A approve, R reject, X select. Phone: one at a time. |
| Library | Grid with filters (type, tags, dates). Tap for details. |

Preview links work for 5 minutes (moderation) and 15 minutes (library). The queue refreshes every 4 minutes.
