variable "aws_region" {
  description = "AWS region for all resources."
  type        = string
  default     = "us-west-2"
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
  description = "Comma-separated list of URLs the Identity service may redirect to after sign-in."
  type        = string
  default     = "http://localhost:3000"
}

# --- Database ---

variable "database_url" {
  description = "PostgreSQL connection string (Supabase early on, Aurora Serverless later)."
  type        = string
  sensitive   = true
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
