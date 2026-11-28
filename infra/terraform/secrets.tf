# Secrets live in Secrets Manager. ECS injects them into containers at start,
# so they never sit in a task definition in plain text.
#
# Note: values passed through Terraform variables are also stored in Terraform
# state. Keep state private and encrypted (see versions.tf).

resource "aws_secretsmanager_secret" "database_url" {
  name                    = "${local.name}/database-url"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "database_url" {
  secret_id     = aws_secretsmanager_secret.database_url.id
  secret_string = var.database_url
}

resource "aws_secretsmanager_secret" "entra_client_secret" {
  name                    = "${local.name}/entra-client-secret"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "entra_client_secret" {
  secret_id     = aws_secretsmanager_secret.entra_client_secret.id
  secret_string = var.entra_client_secret
}

# Shared secret for the email and SMS ingest webhooks (X-Webhook-Secret header).
# Generated here, injected into the ingest service, and read once by whoever
# sets up the email or SMS provider:
#   aws secretsmanager get-secret-value --secret-id <ingest_webhook_secret_name output> \
#     --query SecretString --output text
# Without it the ingest service refuses every webhook request.
resource "random_password" "ingest_webhook" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "ingest_webhook" {
  name                    = "${local.name}/ingest-webhook-secret"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "ingest_webhook" {
  secret_id     = aws_secretsmanager_secret.ingest_webhook.id
  secret_string = random_password.ingest_webhook.result
}

# The CloudFront private key is NOT managed here, so it never enters Terraform
# state. Create the key pair locally, put the public half in
# cloudfront_public_key_pem, then store the private half with:
#   aws secretsmanager put-secret-value \
#     --secret-id <cloudfront_private_key_secret_name output> \
#     --secret-string file://private_key.pem
resource "aws_secretsmanager_secret" "cloudfront_private_key" {
  name                    = "${local.name}/cloudfront-private-key"
  recovery_window_in_days = 7
}

# Ad-platform tokens (Meta, Google, TikTok, ...) are created per channel by the
# Channel Publisher in Phase 2, under the "${local.name}/channels/" prefix.
