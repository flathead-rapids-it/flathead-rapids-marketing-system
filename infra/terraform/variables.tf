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
  default     = ""
}

variable "roles_graph_auth" {
  description = "How that app proves who it is: federated (AWS signs a token, no secret), secret (client secret in Secrets Manager), or empty (off)."
  type        = string
  default     = ""
  validation {
    condition     = contains(["", "federated", "secret"], var.roles_graph_auth)
    error_message = "roles_graph_auth must be empty, federated or secret."
  }
}

variable "roles_write_enabled" {
  description = "Let admins CHANGE roles from the portal. Off = the screen is read-only even when connected."
  type        = bool
  default     = false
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
