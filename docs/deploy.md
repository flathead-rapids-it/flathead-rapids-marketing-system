# Deploy plan: staging on AWS

Goal: a working upload page at **https://upload.flatheadrapids.com**, backed by the real services in AWS, that we can test end to end with fake data.

## Where things stand

| Done | |
|---|---|
| Database | Aurora DSQL cluster in us-east-2, tables created, 15 of 15 smoke checks pass |
| Terraform | `terraform plan` on the real account is clean: 119 to add, 0 errors. **Nothing applied.** |
| Code | Services, portal, sign-in, CI, Docker images all build and pass tests |
| AWS rule | The organization only allows **us-east-2**. All resources live there. |

## Pipeline problems found and fixed

Found by reading the code against the events each step sends. All six are fixed, each with a test.

| # | Problem | Fix |
|---|---|---|
| 1 | The `media.guard.approved` event had no file location, type, or size | Event now carries `storage_key`, `mime_type`, `size_bytes`. Saved with the result by migration `002` |
| 2 | Catalog copied from the staging bucket with `file_id` as key | Guard approvals copy from the quarantine bucket by `storage_key` |
| 3 | Every catalog entry got placeholder type and size | Real values come from the event. Media type comes from the mime type |
| 4 | Manual approve sent no event | Manual approve now sends the same event |
| 5 | Rejected photos stayed in storage | Reject (auto or manual) deletes the file at once |
| 6 | Catalog could not read the library, so tags failed silently | Role can read the library and quarantine. Tag errors are now logged |

Migration `002` must run on the staging database before the guard Lambda is deployed.

## Steps, in order

| # | Step | Needs from you |
|---|---|---|
| 1 | Fix the six problems above, with tests (done) | nothing |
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

All five web APIs run on Lambda (`api_backend = "lambda"`), so nothing runs when nobody uses the site.

| Item | Per month |
|---|---|
| Idle: 3 secrets ($0.40 each), a private DNS zone ($0.50), everything else pennies | about **$2–3** |
| Requests: API Gateway + Lambda, first 1 million requests free | about **$0** at this size |
| Daily database backups, kept 35 days | well under **$1** |

The Fargate containers still exist with 0 tasks and cost nothing. `api_backend = "ecs"` plus `service_desired_counts` brings them back.

## Test checklist

1. Open the page on a phone. Take a photo with the camera button. It shows **Received**.
2. The file appears in the quarantine bucket, then Rekognition screens it.
3. A clean photo arrives in the library bucket with tags, and a row in the catalog.
4. A photo that Rekognition flags goes to the manual review list. Approve it, and it reaches the catalog. Reject one, and it is deleted.
5. Sign in with Microsoft as a team member. The page says files go straight to the library. Upload one and see it skip screening.
6. Sign in as someone with no role. The page says files will be screened.
7. Upload a PDF, and a photo over 50 MB. Both are refused with a clear message.
8. Check the dead-letter queue is empty and the logs show no errors.
