# Settings > Credentials (portal): lets an admin see whether each channel credential is set, store a new value, and run a
# read-only Check. The ads web API Lambda does this, so it needs access to exactly these secrets and nothing else in Secrets Manager.
#
# Least privilege:
#   - describe, read and write ONLY on the secret ARNs listed below (no wildcard, no other secret).
#   - no Delete, no Restore, no Rotate, no Create, no policy changes, no List.
#   - the API never returns a value: it reads one to learn which fields exist and to run a Check, then drops it (see
#     services/13-ads-manager/src/routes/credentials.ts). The route is admin only.
# Terraform makes no values. NOT applied by the pull request that added this file.

locals {
  # Channel id (the portal's) to the secret that holds it. A channel missing here is not managed from the portal.
  credential_secrets = {
    meta_ads       = aws_secretsmanager_secret.ads["meta"]
    google_ads     = aws_secretsmanager_secret.ads["google"]
    tiktok_ads     = aws_secretsmanager_secret.ads["tiktok"]
    x_ads          = aws_secretsmanager_secret.ads["x"]
    x_sandbox      = aws_secretsmanager_secret.ads["x-sandbox"]
    amazon_ads     = aws_secretsmanager_secret.ads["amazon"]
    meta_publisher = aws_secretsmanager_secret.meta_token
    youtube_oauth  = aws_secretsmanager_secret.youtube_oauth
  }

  credentials_env = { CREDENTIAL_SECRET_NAMES = jsonencode({ for k, s in local.credential_secrets : k => s.name }) }
}

data "aws_iam_policy_document" "ads_api_credentials" {
  statement {
    sid       = "CredentialsPage"
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:DescribeSecret"]
    resources = [for s in local.credential_secrets : s.arn]
  }
}

resource "aws_iam_role_policy" "ads_api_credentials" {
  name   = "ads-api-credentials"
  role   = aws_iam_role.ads_api.id
  policy = data.aws_iam_policy_document.ads_api_credentials.json
}
