# Mail (mass email): index, infrastructure and owner steps

## Index

This file stays the home of the infrastructure and owner steps below (Terraform comments point at its sections). The portal pages of the Email area are documented one file per area, in `docs/mail/`. Each file is created and edited only by its owner PR of the Email redesign (`mass-email/redesign/design-v2.md`, section 10), so two PRs never edit one doc.

| Area | File | Owner PR |
|---|---|---|
| Frame, tabs, routes, stubs | `docs/mail/frame.md` | 1 |
| Overview | `docs/mail/overview.md` | 3 |
| Emails list and calendar | `docs/mail/emails.md` | 4 |
| Email detail and the send gate | `docs/mail/send-gate.md` | 5 |
| Create flow | `docs/mail/create-flow.md` | 6 |
| Templates | `docs/mail/templates.md` | 7 |
| Reports | `docs/mail/reports.md` | 8b |
| Settings | `docs/mail/settings.md` | 9 |
| Opted out (moves to People) | `docs/mail/opted-out.md` | 2 |

A file that does not exist yet has not been written by its PR.

Code lives in `services/12-mail` (built in later PRs). This page covers what PR M1 put in place: AWS setup in `infra/terraform/mail.tf`, the safety switches, and the steps only the owner can do. Region: **us-east-2 only** (the organization blocks every other region for SES). M1 sends no email and changes nothing about the upload one-time codes.

## What exists after `terraform apply`

| Thing | Name | Used by |
|---|---|---|
| SES configuration sets | `frys-marketing` (suppress bounce + complaint), `frys-guaranteed` (suppress bounce only), `frys-otp` (reserved, not wired) | the send code names one on every send |
| SES events | both mail sets publish SEND, REJECT, BOUNCE, COMPLAINT, DELIVERY, DELIVERY_DELAY, RENDERING_FAILURE to SNS | events worker |
| SNS topic | `frys-staging-mail-events` | SES -> SQS |
| Events queue + DLQ | `frys-staging-mail-events`, `frys-staging-mail-events-dlq` (5 tries) | events worker |
| Send queue + DLQ | `frys-staging-mail-send`, `frys-staging-mail-send-dlq` (4 tries, visibility 180 s) | send worker |
| Web API Lambda | `frys-staging-mail-api` (route `ANY /mail/v1/{proxy+}`, DB role `frys_mail`) | portal |
| Worker Lambdas | `frys-staging-mail-send`, `-events`, `-sweeper` (entry files `src/send-lambda.ts`, `src/events-lambda.ts`, `src/sweeper-lambda.ts`) | queues, schedule |
| Public route | `ANY /mail/v1/public/{proxy+}`, throttled to 5 requests/s (burst 10), own route so it can be switched off alone | unsubscribe |
| Token key | secrets `frys-staging/mail-token-key` and `.../mail-token-key-previous`, JSON `{"kid","key"}` | env `MAIL_TOKEN_KEY`, `MAIL_TOKEN_KEY_PREVIOUS` |
| Schedules | group `frys-staging-mail`; sweeper every 5 minutes (off until `mail_sweeper_enabled = true`) | sweeper |
| Kill policy | `frys-staging-mail-send-deny` (not attached to anything) | emergencies |
| Alarms | DLQ not empty (2), Lambda errors (3), SES bounce rate over 3%, SES complaint rate over 0.05% | CloudWatch console (no notification target yet) |

The send worker runs with SQS `maximum_concurrency = 2`. A function-level reservation is not used (it was refused when the account limit was 10; see the quota note below).

## Applying this: who and how

No CI job runs Terraform. **The owner runs the apply by hand** after `aws login`, from `infra/terraform`:

```bash
terraform init -backend-config="bucket=frys-terraform-state-<account-id>"
terraform plan -out=mail.plan      # read it: M1 should show only additions
terraform apply mail.plan
```

Expected plan for M1 (checked against the live state on 2026-12-13): about 61 to add, 0 to destroy, and these changes in place: the API stage (one new throttled route), the GitHub deploy role (the new function ARNs). **Also check for two unrelated changes on `aws_lambda_function.api["identity"]`** (`GRAPH_AUTH` and `GRAPH_CLIENT_ID` going to null). They appear when your `terraform.tfvars` lacks `roles_graph_client_id` / `roles_graph_auth` that are set live. Put the live values into your tfvars first, or the apply disconnects Settings > Users and roles. That is not part of the mail change.

**Order:** apply this *before* the first PR that adds code under `services/12-mail` merges. Deploy Lambdas updates `frys-staging-mail-*` once zips exist, and fails if the functions are not there yet. Migrations (M2 and later) are run by hand as before (`npm run db:migrate`), and `node scripts/db-roles.mjs` must run after the apply so `frys_mail` can be assumed by the new IAM roles.

## Send mode and the go-live flag

Settings in `infra/terraform/variables.tf` (set in `terraform.tfvars`):

| Variable | Default | Meaning |
|---|---|---|
| `mail_send_mode` | `off` | `off`: nothing sent. `dryrun`: the pipeline runs, SES is never called. `allowlist`: only allow-listed addresses. `live`: everyone. |
| `mail_go_live` | `false` | The owner's go-live flag. |
| `mail_env` | `staging` | `staging` while one database cluster also serves the live portal. |
| `mail_allowed_recipients` | simulator only | Recipient patterns IAM allows while `mail_go_live` is false. |
| `mail_from_addresses` | `news@`, `office@flatheadrapids.com` | Only these From addresses can be used (IAM). |

Three layers stop an accidental send:

1. **Env.** `MAIL_SEND_MODE` is the effective mode. `live` with `mail_go_live = false` is turned into `off` by Terraform (and `terraform plan` shows a warning). `MAIL_LIVE_OK` is `1` only when `mail_go_live = true`. The service must treat anything other than `MAIL_LIVE_OK=1` as "never live".
2. **IAM.** While `mail_go_live` is false, the send and API roles can call SES only for recipients in `mail_allowed_recipients` (plus `*@simulator.amazonses.com`). So an allow-list test to a real address needs that address in the variable and an apply.
3. **Code and database** (M7): the single send function checks the mode, the database allow-list and the paused flag before each message.

To go live: pass the go-live check (M11), then set `mail_go_live = true` and `mail_send_mode = "live"`, plan, apply. **needs you** (only the owner decides this).

## Stopping mail (kill drill)

Any of these, fastest first. Each can be undone.

```bash
# 1. Stop SES for the mail sets (no deploy, takes effect at once). Undo: --sending-enabled
aws sesv2 put-configuration-set-sending-options --configuration-set-name frys-marketing  --no-sending-enabled --region us-east-2
aws sesv2 put-configuration-set-sending-options --configuration-set-name frys-guaranteed --no-sending-enabled --region us-east-2

# 2. Deny SES to the mail roles. Undo: detach-role-policy with the same arguments
aws iam attach-role-policy --role-name frys-staging-mail-send-lambda --policy-arn arn:aws:iam::<account-id>:policy/frys-staging-mail-send-deny
aws iam attach-role-policy --role-name frys-staging-mail-api         --policy-arn arn:aws:iam::<account-id>:policy/frys-staging-mail-send-deny

# 3. Mode off through Terraform: set mail_send_mode = "off", plan, apply.
```

Step 2 will show as drift in the next plan (Terraform does not manage the attachment). Detach it when the incident is over. The upload one-time codes use another role (`frys-staging-ingest-api`) and the default config set, so none of these stop them.

## Rotating the unsubscribe-token key

Tokens carry the `kid`. The service verifies with the current key and the previous key, picked by `kid`.

1. Copy the current secret value into `.../mail-token-key-previous` (read and pipe, never print):
   `aws secretsmanager put-secret-value --secret-id frys-staging/mail-token-key-previous --secret-string "$(aws secretsmanager get-secret-value --secret-id frys-staging/mail-token-key --query SecretString --output text)" --region us-east-2`
2. Set `mail_token_kid = "k2"` (a new name) in tfvars, then `terraform apply -replace=random_password.mail_token_key`.
3. Redeploy or touch the four mail Lambdas so warm ones reload the secret (run Deploy Lambdas, or change any setting).
4. Wait as long as your longest-lived token (unsubscribe links in sent mail are long-lived: keep the previous key as long as those links must work), then reset the previous secret to `{"kid":"none","key":""}`.

## Owner steps

**None are needed to merge or apply M1** beyond the apply above. These come later (all labelled **needs you**):

| Step | When | Status checked on 2026-12-13 |
|---|---|---|
| **needs you**: run `terraform apply` (above) | before M2 merges | not run |
| **needs you**: DMARC review | before the first real send | Live DNS: `_dmarc.flatheadrapids.com` = `v=DMARC1; p=none; rua=mailto:c78d47196b71.a@dmarcinput.com; ruf=mailto:c78d47196b71.f@dmarcinput.com; sp=none; fo=1`. Policy is `none` (monitor only). That is enough for Gmail and Yahoo bulk rules. Read the reports for a few weeks of clean mail, then move to `p=quarantine`. SPF on the root domain lists only Microsoft; mail from SES passes DMARC through DKIM (domain `flatheadrapids.com`, DKIM on) and through SPF on the `mail.` bounce domain. |
| **needs you**: Lambda concurrency quota | before M7 | Read-only check: Lambda `ConcurrentExecutions` in us-east-2 now shows **1000** (`aws lambda get-account-settings`), so the request looks already done. Nothing to file. The send worker stays capped at 2 on the queue anyway. A later PR may add a reservation. |
| **needs you**: SES use-case update | before the first marketing send | SES account is in production, 50,000 a day, 14 a second, but the request was filed as `TRANSACTIONAL`. See below. Not submitted. |
| **needs you**: club hostname for the unsubscribe link (DNS + certificate), set `mail_public_base_url` | before M5 ships to production | open |
| **needs you**: shared reply mailbox (for example `info@`) in Microsoft 365, used as Reply-To | before the first send | open |
| **needs you**: Google Postmaster Tools TXT record | before the first real send | open |

Open and click tracking is built but OFF until the owner runs the three steps in "Open and click tracking" below.

### SES use-case update (marketing mail)

The account's mail type on file is `TRANSACTIONAL` (case 179661899500696). Marketing mail to the community should be declared. Two routes; neither is submitted by this PR.

- Console: SES (us-east-2) > Account dashboard > the account details panel > **Edit** (or the production-access details), choose **Marketing**, keep the website `https://upload.flatheadrapids.com`, and describe the use: club newsletters to parents and players who gave their address, opt-out link and one-click unsubscribe in every marketing mail, bounces and complaints handled automatically, a separate configuration set for marketing.
- CLI (the documented form for the production-access request; whether it updates an account that is already in production is **unverified**):

```bash
aws sesv2 put-account-details --region us-east-2 \
  --production-access-enabled \
  --mail-type MARKETING \
  --website-url https://upload.flatheadrapids.com \
  --additional-contact-email-addresses <owner contact> \
  --contact-language EN \
  --use-case-description "<text as above>"
```

If SES refuses the call for a production account, open an AWS Support case (Service limit increase > SES) with the same text. Check the result with `aws sesv2 get-account --region us-east-2`.

## Known limits

- IAM cannot require a configuration set on `SendEmail` (no condition key found in the SES docs read for this PR). The code must pass one on every send; the go-live script checks it.
- AWS/SES reputation alarms are account-wide and have no notification target yet.
- SNS topic has no encryption of its own (SES cannot publish to a topic using the AWS-managed SNS key). Events hold recipient addresses and sit encrypted in SQS after delivery.
- The SES identity, MAIL FROM and account settings stay outside Terraform (set by CLI on 2026-12-07). Only the configuration sets and events are in Terraform.
- `frys-otp` exists but the ingest Lambda still uses the account default set `my-first-configuration-set`. Moving it is a separate change.

## Contact fields (migration 010)

- **Phone**: a `contact_points` row with channel `sms`, stored as E.164, linked to a person like an email. Routes `/people/:id/phones`. Texting is not built: no consent flow, no sends, and `ENABLED_CHANNELS` stays `['email']`, so the audience resolver never reads these rows. Email routes and relationship auto-links only see channel `email`; `createRecipient` refuses a non-email link.
- **Postal address**: table `person_postal_addresses`, routes `/people/:id/postal-addresses`. Closed with `removed_at`, never deleted. Club records only: no sending code reads it. Audit rows use entity `person` (the audit table's entity list cannot grow on DSQL) with `changes.postal_address_id`.
- **Gender**: nullable `people.gender`, `female` or `male` (checked in code, DSQL cannot add a CHECK with ADD COLUMN). NULL means not recorded. Never read by audience or send code.
- **CSV**: optional columns `gender`, `phone`, `address_kind`, `address_line1`, `address_line2`, `city`, `region`, `postal_code`, `country`. Older files import unchanged. Import changes for postal addresses are logged as `person_fill` with `detail.postal_address_id` for the same reason.

## SES events and reports (migration 011)

- **Path**: SES configuration set -> SNS `frys-staging-mail-events` -> SQS `frys-staging-mail-events` (raw delivery) -> Lambda `frys-staging-mail-events` (`src/events-lambda.ts`, `src/worker/events.ts`). The worker reads the body as the SES event, or as an SNS envelope around it.
- **One transaction per event**: the `mail_events` row (UNIQUE `dedupe_key`) and its effect are written together, so a repeated event changes nothing and a crash cannot lose the effect. Any failed record fails the batch (SQS retries, then the DLQ); the good records were already applied and repeat harmlessly.
- **Effects**: Delivery sets `delivered`. A permanent Bounce sets `bounced` and adds a suppression for **all** mail (source `bounce`, `reason_code` `other`, the text says why, because migration 007 has no bounce reason). A Complaint sets `complained` and adds the same kind of row (source `complaint`), guaranteed mail included (M5 decision). A `not-spam` notice is only recorded. Transient and Undetermined bounces change nothing until the 3rd in 30 days on one address, then the address is suppressed. Reject and RenderingFailure turn the row `failed`. Delivery delay, Send, Open and Click are only recorded.
- **Forward only**: `sent < delivered < bounced < complained`. A late Delivery never undoes a bounce.
- **Which row**: by `ses_message_id`, or by the `recipient_id` and `send_id` tags when the event arrives before the send worker has stored the message id. A mail with no recipient row (a test send, an unknown id) gets an event row and no effect.
- **Reputation guard**: after a bounce or complaint, a `queued` or `sending` send with at least 50 mails accepted is paused (`pause_reason` `bounce_rate` over 5%, or `complaint_rate` over 0.3%). A person resumes or cancels. The gate already holds mail of a paused send.
- **Open and click**: stored once each (`dedupe_key` = type, message id, time, link), per recipient, with the link for a click. They never change a status, an opt-out or a suppression. They are zero until tracking is on (next section).
- **Reports** (`openapi/reports.yaml`): `GET /mail/v1/sends/:id/report`, `GET /mail/v1/sends/:id/events`, `GET /mail/v1/reports/sends`. Delivered, bounced and complained come first; every row is in exactly one number.
- **Apply**: `node scripts/migrate.mjs --lint`, `--status`, apply 011, then `node scripts/db-roles.mjs` (grants `mail_events` select and insert), then run Deploy Lambdas by hand.

## Scheduling and the sweeper (M7b)

- **Schedule**: `POST /mail/v1/sends/:id/schedule {scheduled_at, expected_count}` on a draft that has had its test send. `scheduled_at` is club time (`2026-12-20T09:30`, zone from the `timezone` setting, America/Denver by default) or a full ISO time. 10 minutes to 120 days ahead. The audience is **not** frozen: it is read again when the send starts, so a later opt-out or bounce is skipped. `POST /sends/:id/unschedule` returns it to draft. Cancel and "Start now" work on a scheduled send.
- **Who starts it**: the sweeper Lambda (`src/sweeper-lambda.ts`, schedule `frys-staging-mail-sweeper`, `rate(5 minutes)`, input `{"action":"sweep"}`). A send starts up to 5 minutes after its time. The schedule is DISABLED until `mail_sweeper_enabled = true` in tfvars and an apply (owner step). No EventBridge one-time schedule per send is used (shortcut in `src/lib/sweep.ts`).
- **A scheduled send goes back to draft** (reason in `mail_sends.error`) when it is more than 60 minutes late, when a blocker appeared (sender switched off, no content, daily cap), or when the audience grew by more than 10% (at least 5) since the count the person confirmed. While `MAIL_SEND_MODE` is off or the kill switch is on it waits, inside the 60 minutes.
- **The sweeper never calls SES** and holds no token key. It does four things: start due sends (queue only), mark rows stuck in `sending` for 15 minutes as `unknown` (never resent by code: a person starts a new send for them), put rows that a paused worker gave back, or whose queue message is 6 hours old, on the queue again, and close sends with nothing left to do.
- **Live check with the SES mailbox simulator**: `npm run ses:check -w services/12-mail -- --api https://<gateway>/mail/v1 --sender-id <uuid> --content-version-id <uuid> [--label run2] [--yes]` with `MAIL_API_TOKEN` set to a staff sign-in token. It mails only `success@`, `bounce@` and `complaint@simulator.amazonses.com` (with `+label`), prints the plan and does nothing without `--yes`, and needs mode `allowlist`. It checks the send, the report, the suppressions and the events (SES to SNS to SQS to the events worker). Use a new `--label` for each later run: the bounce and complaint addresses stay suppressed.
- **Same live check from the portal, no token**: an admin opens Mail > Settings > Live check (`/mail/live-check/`) and presses "Run live check". It runs the same 11 checks with the admin's own sign-in (`apps/marketing-portal/lib/mail-live-check.ts`), picks the `news@flatheadrapids.com` sender and its own simulator layout and message, and refuses unless the mode is `allowlist` and the kill switch is off. It has no control that changes the mode (Terraform does that). Each run uses a new label.

## Unsubscribe host

`mail_public_base_url` is a bare `https://<host>` (no path). The mail links to `<host>/unsubscribe/?t=<token>` (a static page of the upload portal) and sends `List-Unsubscribe: <host>/mail/v1/public/unsubscribe/<token>` for one-click POST. `infra/terraform/mail-unsubscribe.tf` puts both on one CloudFront site: the upload portal bucket for the page, the HTTP API for `/mail/v1/public/*`. Steps (each its own apply, DNS is at GoDaddy): set `mail_unsubscribe_domain`; add the certificate CNAME; set `mail_unsubscribe_certificate_validated = true`; add the host CNAME; check with curl; then set `mail_public_base_url`. While `MAIL_SEND_MODE` is `off` the public API answers 503, so the check expects 503 from the API route and 200 from the page.

## Open and click tracking

Both configuration sets (`frys-marketing`, `frys-guaranteed`) track opens and clicks once tracking is on. SES adds a pixel and rewrites each link in the HTML body to `https://track.flatheadrapids.com/...`, which redirects to the real address. Plain-text parts are not tracked. Opens are not reliable (some mail apps load images on their own, others block them). Clicks are reliable.

Three Terraform steps, each its own apply (`infra/terraform/mail-tracking.tf`), because DNS is at GoDaddy:

1. Defaults. Creates the certificate (pending) and the CloudFront site on its `*.cloudfront.net` name. Mail does not change.
2. `mail_tracking_certificate_validated = true`, after the certificate DNS record exists. Puts `track.flatheadrapids.com` on the site.
3. `mail_tracking_enabled = true`, after `https://track.flatheadrapids.com/favicon.ico` answers (header `x-amz-ses-region: us-east-2`). Adds `OPEN` and `CLICK` event types and the custom redirect domain (`https_policy = REQUIRE`) to both sets, and `MAIL_TRACKING=1` to the four mail Lambdas.

`MAIL_TRACKING=1` makes the mail builder mark the body unsubscribe link `ses:no-track`, so it is never rewritten. `List-Unsubscribe` is a header and SES does not touch it. Rollback: set `mail_tracking_enabled = false` and apply. Mail then has a plain pixel-free body again. Old mails keep working because the tracking host stays up.
