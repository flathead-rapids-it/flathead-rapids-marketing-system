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

variable "entra_client_secret" {
  description = "Entra app registration client secret."
  type        = string
  sensitive   = true
}

variable "allowed_redirect_uris" {
  description = "Comma-separated list of web addresses the portals run at. Used for API and upload CORS and sign-in redirects."
  type        = string
  default     = "http://localhost:3000,https://upload.flatheadrapids.com"
}

# --- Compute ---

variable "service_desired_count" {
  description = "Tasks per Fargate service. Keep 0 until images are pushed to ECR, then set 1. 0 costs nothing."
  type        = number
  default     = 0
}

variable "task_cpu" {
  description = "Fargate CPU units per task."
  type        = number
  default     = 256
}

variable "task_memory" {
  description = "Fargate memory (MiB) per task."
  type        = number
  default     = 512
}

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

# --- Upload portal hosting ---

variable "portal_domain" {
  description = "Public address of the upload portal. Empty turns portal hosting off."
  type        = string
  default     = "upload.flatheadrapids.com"
}

variable "portal_certificate_validated" {
  description = "Set true on the second apply, after the certificate validation record is in DNS. See portal.tf."
  type        = bool
  default     = false
}

variable "service_desired_counts" {
  description = "Per-service Fargate task counts. Overrides service_desired_count. Example: { ingest = 1 }"
  type        = map(number)
  default     = {}
}

# --- Web APIs ---

variable "api_backend" {
  description = "Where the API sends requests: \"lambda\" (pay per request) or \"ecs\" (always-on containers)."
  type        = string
  default     = "lambda"

  validation {
    condition     = contains(["lambda", "ecs"], var.api_backend)
    error_message = "api_backend must be \"lambda\" or \"ecs\"."
  }
}

variable "backup_retention_days" {
  description = "How long each daily database backup is kept."
  type        = number
  default     = 35
}

variable "db_service_roles" {
  description = "Each service signs in to the database with its own limited role instead of admin. Run scripts/db-roles.mjs first."
  type        = bool
  default     = false
}
