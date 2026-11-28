# Deploy plan: staging on AWS

Goal: a working upload page at **https://upload.flatheadrapids.com**, backed by the real services in AWS, that we can test end to end with fake data.

## Where things stand

| Done | |
|---|---|
| Database | Aurora DSQL cluster in us-east-2, tables created, 15 of 15 smoke checks pass |
| Terraform | `terraform plan` on the real account is clean: 119 to add, 0 errors. **Nothing applied.** |
| Code | Services, portal, sign-in, CI, Docker images all build and pass tests |
| AWS rule | The organization only allows **us-east-2**. All resources live there. |

## Known problems to fix before the first test

The anonymous upload path (what a parent uses) does not work end to end yet. Found by reading the code against the events each step sends:

1. **Screening never says where the photo is.** The `media.guard.approved` event carries only `file_id` and scores. The catalog step needs the file's location, type, and size.
2. **The catalog step looks in the wrong bucket.** It copies from the staging bucket using `file_id` as the key. Anonymous uploads are in the quarantine bucket under `uploads/<session>/<file>/<name>`. The copy fails.
3. **Every catalog entry gets a placeholder type and size** (`application/octet-stream`, 0 bytes) and `photo` in its event.
4. **Approving a flagged photo by hand does nothing downstream.** The review screen updates the database but sends no `approved` event, so the catalog never hears of it.
5. **Rejected photos stay in storage** until the 7-day cleanup. A rejected photo should be deleted at once.
6. **The catalog step cannot read the files it just stored.** It asks Rekognition for tags, but its role has no read permission on the library bucket. The tag step swallows the error and returns no tags, so it fails silently.

Fix: put `storage_key`, `mime_type`, and `size_bytes` in the guard events (and save them with the moderation result in a new migration `002`); have the catalog read from quarantine for guard approvals; send the event on manual approval; delete on rejection; add the missing permissions. Each gets a test.

## Steps, in order

| # | Step | Needs from you |
|---|---|---|
| 1 | Fix the six problems above, with tests | nothing |
| 2 | Build the deploy pieces: portal hosting in Terraform, a portal deploy workflow, a Lambda packaging workflow, per-service container counts | nothing |
| 3 | Create the Terraform state bucket (versioned, encrypted, private) so state is not on a laptop | nothing |
| 4 | `terraform import` the DSQL cluster, then **plan and apply** | your OK on the plan |
| 5 | Add 2 DNS records at GoDaddy (below) | you, or a GoDaddy token |
| 6 | Add the portal URL as a redirect URL in Entra | your OK |
| 7 | Run the deploy workflows: images, Lambdas, portal | nothing |
| 8 | Test | you, on a phone |

## DNS: two records, then done

Everything else about `flatheadrapids.com` stays as it is: the SportsEngine website, Microsoft 365 mail, the apex record.

| Type | Name | Points to | Why |
|---|---|---|---|
| CNAME | `_<random>.upload` | `_<random>.acm-validations.aws.` | Proves to AWS that you own the name, so it issues the free HTTPS certificate |
| CNAME | `upload` | `<distribution>.cloudfront.net` | Sends the page to CloudFront |

Both values come from Terraform output after the first apply. GoDaddy adds `.flatheadrapids.com` to the name for you.

Doing it by hand takes a few minutes. A GoDaddy API token works too, but its DNS rights cover the **whole domain**, including mail records. If you use one: create a token with only `domains.dns:update` and `domains.domain:read`, set it to expire in 7 days, and revoke it after. Keep it in a private file, never in chat. Any script we write for it must only ever add records, never change or remove one.

## The portal

- Built as plain static files (`NEXT_OUTPUT=export`), stored in a private S3 bucket, served by CloudFront with HTTPS, security headers, and caching.
- The sign-in setup page (`/debug`) is a dev-only file. It does not exist in any production build.
- Build-time settings: the API address (`<api>/ingest/v1`), the Entra tenant and client IDs.
- The API address starts as the default AWS address. A nicer `api.flatheadrapids.com` can come later.

## Cost while testing

| Item | Per month |
|---|---|
| Idle: 3 secrets ($0.40 each), a private DNS zone ($0.50), everything else pennies | about **$2–3** |
| Add the ingest container (the only one the upload test needs) | about **+$12.65** |
| All 5 containers, if you want the full admin APIs | about **+$63** |

Only the ingest service needs a running container to test uploads. Screening and cataloging run as Lambdas, which cost nothing idle. Set `service_desired_counts` back to 0 whenever you are not testing.

## Test checklist

1. Open the page on a phone. Take a photo with the camera button. It shows **Received**.
2. The file appears in the quarantine bucket, then Rekognition screens it.
3. A clean photo arrives in the library bucket with tags, and a row in the catalog.
4. A photo that Rekognition flags goes to the manual review list. Approve it, and it reaches the catalog. Reject one, and it is deleted.
5. Sign in with Microsoft as a team member. The page says files go straight to the library. Upload one and see it skip screening.
6. Sign in as someone with no role. The page says files will be screened.
7. Upload a PDF, and a photo over 50 MB. Both are refused with a clear message.
8. Check the dead-letter queue is empty and the logs show no errors.
