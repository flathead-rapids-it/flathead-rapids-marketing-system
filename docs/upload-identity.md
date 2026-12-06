# Upload identity (name + verified contact)

The Upload site asks each uploader for a name and an email. The server emails a 6 digit code (10 minutes, 5 tries, 5 sends per contact and 20 per network address per hour). A correct code returns a signed token valid 90 days. "Remember me" keeps name, contact and token in the browser.

Text message codes use the same flow. They stay hidden until `sms_enabled` is true.

Nothing stores a code: only a keyed hash. Nothing logs an email, number or code.

## Rollout order (the old page keeps working throughout)

1. Merge. Run migration `002` (`npm run db:migrate -- --dsql <endpoint>`). Apply Terraform. The new variables default to off, so the API still accepts anonymous uploads.
2. Deploy the upload portal. With `require_verified_contact = false` the page shows "Who is sending? (optional for now)" and uploads work either way.
3. Do the owner steps below, then set `require_verified_contact = true` and apply Terraform. From then on the API refuses uploads without a verified token.

## Owner steps: email (SES, region us-east-2)

SES starts in the sandbox: it can only send to verified addresses.

1. SES console, region us-east-2, Verified identities, Create identity, Domain `flatheadrapids.com`. Add the three DKIM CNAME records it shows to DNS. Wait for Verified.
2. Account dashboard, Request production access. Use case: one-time sign-in codes to people who ask for them. Approval usually takes up to 1 day.
3. Set `upload_sender_email = "uploads@flatheadrapids.com"` (any address on the verified domain) in Terraform variables and apply.

Cost: $0.10 per 1,000 emails. Expect cents per month.

## Owner steps: text messages (optional, takes days)

US numbers must be registered. Nothing here is bought by the code.

1. End User Messaging SMS console, us-east-2. Request a toll-free number (or a 10DLC brand and campaign). Toll-free is simpler for low volume.
2. Submit the toll-free registration (business details, use case, sample message, opt-in page). Review takes days to a few weeks.
3. Move the account out of the SMS sandbox (request production access in the same console).
4. Set `sms_origination_identity` to the number ID and `sms_enabled = true`, then apply.

Cost estimate: toll-free number about $2 per month, plus about $0.008 per US message and carrier fees. 500 codes per month is about $6 to $8 in total. A 10DLC brand and campaign adds one-time and monthly fees (about $15 to $50 to start). Check current prices on the AWS pricing page before buying.

## Who sent each file (tracking)

The uploader's name and verified contact travel with every new file: upload session metadata, the `media.uploaded.*` event, `moderation_results` (guard), the `media.guard.approved` event, then `media_assets` (catalog). Signed-in staff are recorded from their Microsoft name and email. Files that arrived before tracking, and files from inbound email or SMS, have no uploader and show "Unknown (before tracking)". Nothing is guessed or backfilled.

Columns: `uploader_name`, `uploader_contact_kind`, `uploader_contact` on `moderation_results` and `media_assets` (migration `004` in `03-media-guard` and `05-media-catalog`). No new tables, so no new database logins are needed.

The Library detail panel and the Moderation screen show "Uploaded by". The Library filter "Uploaded by" matches part of the name or email. Emails and numbers are never written to logs or to the `events` table.

Order: run both `004` migrations first (`npm run db:migrate -- --dsql <endpoint>`), then deploy the Lambdas and the marketing portal. The new catalog code reads the new columns, so deploying it first would fail.
