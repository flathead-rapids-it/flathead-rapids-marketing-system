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

variable "ads_portal_url" {
  description = "Where the browser goes after a platform sign-in (the Credentials page lives under it). No trailing slash."
  type        = string
  default     = "https://marketing.flatheadrapids.com"
}

variable "amazon_lwa_region" {
  description = "Login with Amazon region for the consent page: na, eu or fe (docs: create-authorization-grant). The tokens work in every region."
  type        = string
  default     = "na"
  validation {
    condition     = contains(["na", "eu", "fe"], var.amazon_lwa_region)
    error_message = "amazon_lwa_region must be na, eu or fe."
  }
}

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

  # OAuth grant (src/credentials/oauth-grant.ts, Amazon only). The return URL is the API gateway's own address: the gateway has no custom
  # domain, and the existing route ANY /ads/v1/credentials/{proxy+} (ads-credentials-lambda.tf) already carries /amazon/callback to this Lambda,
  # with no authorizer on the gateway (the browser coming from Amazon has no Authorization header). The owner adds this exact value under
  # "Allowed Return URLs" in the Login with Amazon app. Changing the gateway address means changing it there too.
  amazon_redirect_uri = "${aws_apigatewayv2_api.main.api_endpoint}/ads/v1/credentials/amazon/callback"

  # Google grant: the owner adds this exact value under "Authorized redirect URIs" of the Web application OAuth client.
  google_redirect_uri = "${aws_apigatewayv2_api.main.api_endpoint}/ads/v1/credentials/google/callback"

  # TikTok grant: same gateway route, owner sets this as the app's Redirect URL in the TikTok API for Business portal.
  tiktok_redirect_uri = "${aws_apigatewayv2_api.main.api_endpoint}/ads/v1/credentials/tiktok/callback"
  # X grant: owner registers this as a Callback URL in the X app (OAuth 2.0 settings). X needs an exact match.
  x_redirect_uri = "${aws_apigatewayv2_api.main.api_endpoint}/ads/v1/credentials/x/callback"

  credentials_env = {
    CREDENTIAL_SECRET_NAMES = jsonencode({ for k, s in local.credential_secrets : k => s.name })
    AMAZON_REDIRECT_URI     = local.amazon_redirect_uri
    AMAZON_LWA_REGION       = var.amazon_lwa_region
    TIKTOK_REDIRECT_URI     = local.tiktok_redirect_uri
    GOOGLE_REDIRECT_URI     = local.google_redirect_uri
    X_REDIRECT_URI          = local.x_redirect_uri
    PORTAL_URL              = var.ads_portal_url
  }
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

# The value to register under Allowed Return URLs in the Login with Amazon app (owner step).
output "amazon_redirect_uri" {
  value = local.amazon_redirect_uri
}

# The value to set as the Redirect URL of the TikTok app (owner step).
output "tiktok_redirect_uri" {
  value = local.tiktok_redirect_uri
}

# The value to register under Authorized redirect URIs in the Google OAuth client (owner step).
output "google_redirect_uri" {
  value = local.google_redirect_uri
}

# The value to add as a Callback URL in the X app (owner step).
output "x_redirect_uri" {
  value = local.x_redirect_uri
}
