variable "aws_region" {
  description = "AWS region for all resources. Flathead Rapids' AWS organization only allows us-east-2, so keep this unless that policy changes."
  type        = string
  default     = "us-east-2"
}

variable "environment" {
  description = "Deployment environment."
  type        = string
  default     = "staging"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "name_prefix" {
  description = "Prefix for resource names."
  type        = string
  default     = "frys"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to deploy through OIDC."
  type        = string
  default     = "flathead-rapids-it/flathead-rapids-marketing-system"
}

variable "github_oidc_subject_prefix" {
  description = "GitHub immutable OIDC subject prefix. Read it with: gh api repos/<owner>/<repo>/actions/oidc/customization/sub (sub_claim_prefix)."
  type        = string
  default     = "repo:flathead-rapids-it@361591839/flathead-rapids-marketing-system@1475049977"
}

variable "create_github_oidc_provider" {
  description = "Create the GitHub OIDC provider. Set false if this AWS account already has one."
  type        = bool
  default     = true
}

# --- Microsoft Entra ID (the only Azure dependency) ---

variable "entra_tenant_id" {
  description = "Entra ID tenant ID."
  type        = string
}

variable "entra_client_id" {
  description = "Entra app registration client ID."
  type        = string
}

# Settings > Users and roles (docs/users-and-roles.md). A SEPARATE Entra app registration from entra_client_id.
variable "roles_graph_client_id" {
  description = "Client ID of the separate Entra app that reads and changes who holds a portal role. Empty = screen shows Not connected."
  type        = string
  # Not a secret (an app id). Kept as the default so a plain apply cannot blank it on the live Lambda.
  default     = "9e1f8c63-8287-4d1e-989b-4c4b2ffaa3a9"
}

variable "roles_graph_auth" {
  description = "How that app proves who it is: federated (AWS signs a token, no secret), secret (client secret in Secrets Manager), or empty (off)."
  type        = string
  default     = "secret"
  validation {
    condition     = contains(["", "federated", "secret"], var.roles_graph_auth)
    error_message = "roles_graph_auth must be empty, federated or secret."
  }
}

variable "roles_write_enabled" {
  description = "Let admins CHANGE roles from the portal. Off = the screen is read-only even when connected. On by default: until the owner grants AppRoleAssignment.ReadWrite.All, Microsoft refuses and the screen says role changes are not enabled."
  type        = bool
  default     = true
}

variable "allowed_redirect_uris" {
  description = "Comma-separated list of web addresses the portals run at. Browsers on these addresses may call the API and upload to S3 (CORS)."
  type        = string
  default     = "http://localhost:3000,https://upload.flatheadrapids.com,http://localhost:3010,https://marketing.flatheadrapids.com"
}

# --- Compute ---

variable "rekognition_threshold" {
  description = "Rekognition moderation confidence (0-100) at or above which content is flagged."
  type        = number
  default     = 50
}

variable "log_retention_days" {
  description = "CloudWatch log retention."
  type        = number
  default     = 30
}

# --- CloudFront signed URLs ---

variable "cloudfront_public_key_pem" {
  description = "PEM public key for CloudFront signed URLs. Leave empty to skip creating the key group (library URLs then cannot be signed)."
  type        = string
  default     = ""
}

# --- Portal hosting ---

variable "portals" {
  description = "Static portals to host, by name. Set certificate_validated = true on the second apply (see portal.tf)."
  type = map(object({
    domain                = string
    certificate_validated = bool
  }))
  default = {
    upload = { domain = "upload.flatheadrapids.com", certificate_validated = false }
  }
}

# --- Web APIs ---

variable "backup_retention_days" {
  description = "How long each daily database backup is kept."
  type        = number
  default     = 35
}

variable "db_service_roles" {
  description = "Each service signs in to the database with its own limited role instead of admin. Run scripts/db-roles.mjs first."
  type        = bool
  default     = true
}

# --- Meta (Phase 2: Channel Publisher) ---

variable "meta_page_id" {
  description = "Facebook Page ID. Public, so plain config."
  type        = string
  default     = "310298758991390"
}

variable "meta_ig_user_id" {
  description = "Instagram Business account ID linked to the Page. Public, so plain config."
  type        = string
  default     = "17841400763565739"
}

variable "measure_backfill_days" {
  description = "How many days back the collector's first post discovery reads on each platform (1 to 800). Later daily runs read the last 7 days."
  type        = number
  default     = 90
  validation {
    condition     = var.measure_backfill_days >= 1 && var.measure_backfill_days <= 800 && floor(var.measure_backfill_days) == var.measure_backfill_days
    error_message = "measure_backfill_days must be a whole number from 1 to 800."
  }
}

variable "meta_graph_version" {
  description = "Graph API version the publisher calls. Pinned so Meta changes cannot surprise us."
  type        = string
  default     = "v23.0"
}

# Upload identity (docs/upload-identity.md). All off or empty until the owner has set up the senders.
variable "require_verified_contact" {
  description = "Refuse uploads that lack a verified email or phone. Turn on only after the page that asks for it is live and email sending works."
  type        = bool
  default     = false
}

variable "upload_sender_email" {
  description = "Verified SES sender for upload codes, for example uploads@flatheadrapids.com. Empty means codes cannot be sent."
  type        = string
  default     = ""
}

variable "sms_enabled" {
  description = "Offer text message codes. Needs a registered sender number first."
  type        = bool
  default     = false
}

variable "sms_origination_identity" {
  description = "Phone number ID or ARN registered in AWS End User Messaging SMS. Empty uses the account default."
  type        = string
  default     = ""
}

# --- Mail (mass email module, services/12-mail; docs/mail.md) ---
# Everything is off until the owner moves it. Sending to real people needs mail_go_live = true AND mail_send_mode = "live".

variable "mail_send_mode" {
  description = "What the mail service may do: off (nothing is sent), dryrun (the pipeline runs, SES is not called), allowlist (only allow-listed addresses), live (everyone; needs mail_go_live)."
  type        = string
  default     = "off"
  validation {
    condition     = contains(["off", "dryrun", "allowlist", "live"], var.mail_send_mode)
    error_message = "mail_send_mode must be off, dryrun, allowlist or live."
  }
}

variable "mail_go_live" {
  description = "The owner's go-live flag. While false, 'live' mode is downgraded to 'off' and IAM lets the mail Lambdas send only to mail_allowed_recipients. Set true only after the go-live check passes (docs/mail.md)."
  type        = bool
  default     = false
}

variable "mail_env" {
  description = "Which data the mail service holds: staging while the one database cluster also serves the live portal, production once a separate cluster exists."
  type        = string
  default     = "staging"
  validation {
    condition     = contains(["staging", "production"], var.mail_env)
    error_message = "mail_env must be staging or production."
  }
}

variable "mail_from_addresses" {
  description = "From addresses the mail Lambdas may use (IAM ses:FromAddress). Must be on the verified domain."
  type        = list(string)
  default     = ["news@flatheadrapids.com", "office@flatheadrapids.com"]
}

variable "mail_allowed_recipients" {
  description = "While mail_go_live is false, IAM lets the mail Lambdas send only to these recipient patterns (ses:Recipients, StringLike). The SES mailbox simulator is always fine. Add the owner's own addresses here for an allow-list test."
  type        = list(string)
  default     = ["*@simulator.amazonses.com"]
}

variable "mail_token_kid" {
  description = "Key id inside the unsubscribe-token key secret. Change it when you rotate the key (docs/mail.md)."
  type        = string
  default     = "k1"
}

variable "mail_sweeper_enabled" {
  description = "Run the mail sweeper every 5 minutes. Leave false until the sweeper code is deployed."
  type        = bool
  default     = false
}

variable "mail_public_base_url" {
  description = "Club hostname that serves the unsubscribe page and link, for example https://upload.flatheadrapids.com. Empty until the owner has set it up."
  type        = string
  default     = ""
}

variable "mail_unsubscribe_domain" {
  description = "Host for the unsubscribe link in mail, for example unsubscribe.flatheadrapids.com (mail-unsubscribe.tf). Step 1 creates its certificate and CloudFront site. Empty means none."
  type        = string
  default     = ""
}

variable "mail_unsubscribe_certificate_validated" {
  description = "Step 2. Set true after the owner added the certificate DNS record, so the domain goes on the CloudFront site."
  type        = bool
  default     = false
}

variable "mail_public_routes_enabled" {
  description = "The public (no sign-in) unsubscribe routes under /mail/v1/public. Turn off to disable them alone."
  type        = bool
  default     = true
}

variable "mail_alarm_email" {
  description = "Where the mail CloudWatch alarms send email (SNS subscription; the address must confirm it once)."
  type        = string
  default     = "it@flatheadrapids.com"
}

# --- Mail open and click tracking (docs/mail.md, "Open and click tracking"). Three steps, each its own apply. ---

variable "mail_tracking_domain" {
  description = "Host for the tracking links in mail (SES custom redirect domain). Step 1 creates its certificate and CloudFront site. Empty turns the whole tracking setup off."
  type        = string
  default     = "track.flatheadrapids.com"
}

variable "mail_tracking_certificate_validated" {
  description = "Step 2. Set true after the owner added the certificate DNS record, so the domain goes on the CloudFront site."
  type        = bool
  default     = false
}

variable "mail_tracking_enabled" {
  description = "Step 3. Set true after the tracking domain answers over https. Turns on OPEN and CLICK events and link rewriting for both mail configuration sets, and the unsubscribe-link guard in the mail Lambdas. Off means mail has no pixel and plain links."
  type        = bool
  default     = false
}
