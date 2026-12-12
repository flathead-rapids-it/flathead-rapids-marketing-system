# Secrets live in Secrets Manager. Each Lambda reads its own at start-up
# (@frys/lambda-http), so they never sit in Lambda settings in plain text.
#
# Note: values passed through Terraform variables are also stored in Terraform
# state. Keep state private and encrypted (see versions.tf).
# The database needs no secret: services sign in to Aurora DSQL with their IAM role.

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

# Signs the "verified contact" tokens and keys the code and address hashes (upload identity).
# Generated here and injected into the ingest service. Changing it signs every uploader out.
resource "random_password" "upload_identity" {
  length  = 64
  special = false
}

resource "aws_secretsmanager_secret" "upload_identity" {
  name                    = "${local.name}/upload-identity-secret"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "upload_identity" {
  secret_id     = aws_secretsmanager_secret.upload_identity.id
  secret_string = random_password.upload_identity.result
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

# Channel tokens live under "${local.name}/channels/". Terraform makes the empty
# secret only; a person puts the value in, so it never enters Terraform state or git.

# Meta (Facebook Page + Instagram) system user token, used by the Channel Publisher.
# Store or replace it with the read-and-pipe command in docs/meta-setup.md.
resource "aws_secretsmanager_secret" "meta_token" {
  name                    = "${local.name}/channels/meta-system-user-token"
  description             = "Meta system user token for organic Facebook and Instagram posts"
  recovery_window_in_days = 7
}

# Client secret of the separate Entra app behind Settings > Users and roles. Only used when roles_graph_auth = "secret".
# Terraform makes the empty secret; the owner stores the value from their own terminal (docs/users-and-roles.md).
resource "aws_secretsmanager_secret" "graph_client_secret" {
  name                    = "${local.name}/graph/roles-app-client-secret"
  description             = "Client secret of the Entra app that manages portal roles (secret mode only)"
  recovery_window_in_days = 7
}
