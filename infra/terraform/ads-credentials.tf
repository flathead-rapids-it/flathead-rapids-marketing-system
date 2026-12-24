# Settings > Credentials (portal): lets an admin see whether each channel credential is set, store a new value, and run a
# read-only Check. It runs in its OWN Lambda (ads-credentials-lambda.tf), so the ads web API role has NO access to any
# secret (review H2). This file holds the channel-to-secret map and the policy of that Lambda's role.
#
# Least privilege:
#   - describe, read and write ONLY on the secret ARNs listed below (no wildcard, no other secret).
#   - no Delete, no Restore, no Rotate, no Create, no policy changes, no List.
#   - the routes never return a value: a value is read to learn which fields exist and to run a Check, then dropped (see
#     services/13-ads-manager/src/routes/credentials.ts). Every route is admin only, checked in that Lambda itself.
#   - two of the eight secrets are not ad credentials: the Meta posting token and the YouTube analytics secret. A stolen admin
#     session can overwrite them through this page. Secrets Manager keeps the old value as AWSPREVIOUS, so a write can be undone:
#     aws secretsmanager update-secret-version-stage --secret-id <name> --version-stage AWSCURRENT --move-to-version-id <previous id>
#       --remove-from-version-id <current id>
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

# The credentials Lambda's role only. The ads API role (ads.tf) gets nothing from here.
data "aws_iam_policy_document" "ads_credentials_secrets" {
  statement {
    sid       = "CredentialsPage"
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:DescribeSecret"]
    resources = [for s in local.credential_secrets : s.arn]
  }
}

resource "aws_iam_role_policy" "ads_credentials_secrets" {
  name   = "ads-credentials-secrets"
  role   = aws_iam_role.ads_credentials.id
  policy = data.aws_iam_policy_document.ads_credentials_secrets.json
}
