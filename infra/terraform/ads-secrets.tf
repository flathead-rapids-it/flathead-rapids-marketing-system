# Ads (slice A3): credentials for writing paid ads. Terraform makes the EMPTY secret only; a person stores the value
# from their own terminal, so it never enters Terraform state, git or chat (same pattern as meta_token in secrets.tf):
#   aws secretsmanager put-secret-value --secret-id frys/ads/<platform> --secret-string file://<platform>.json
#
# Names are the naming contract (docs/ads-naming.md). They do NOT carry the environment: one set per account.
# These are NOT the organic or the read-only measurement credentials. A leaked organic token must not be able to spend.
# Only the ads executor and the ads kill Lambda may read them (ads.tf), plus the credentials Lambda (Settings > Credentials,
# ads-credentials.tf: read to show which fields are set and to run a Check, write to store a value). The ads web API has no access.
#
# Shapes (names only):
#   meta    {system_user_token, ad_account_id}     token scope ads_management; a NEW system-user token
#   google  {client_id, client_secret, refresh_token, login_customer_id, customer_id}   (no developer token, see review 1.2)
#   tiktok  {app_id, secret, access_token, advertiser_id}
#   x       {client_id, client_secret, refresh_token, access_token, expires_at, account_id, funding_instrument_id}  (OAuth 2.0; access_token and expires_at are written by the adapter)
#           (the X adapter refuses to create or edit without funding_instrument_id)
#   x-sandbox  same shape as x, with the X SANDBOX credentials. Sandbox and production credentials must never share a
#           secret: set ad_accounts.credential_ref of the sandbox account to frys/ads/x-sandbox.
#   The adapters take the account id from the ad_accounts row (platform_account_id); ad_account_id / customer_id /
#   advertiser_id / account_id in the secret are not read as the source of truth.
#   Meta and Google have no separate sandbox secret: Meta has no sandbox, Google test accounts use their own account row.
#   The executor accepts only the names Terraform makes here (ADS_SECRET_NAMES), so a new credential needs a name added below.
#   amazon  {client_id, client_secret, refresh_token, profile_id}   (built only if the owner says yes to DSP)

locals {
  ads_platforms = toset(["meta", "google", "tiktok", "x", "x-sandbox", "amazon"])
}

resource "aws_secretsmanager_secret" "ads" {
  for_each                = local.ads_platforms
  name                    = "${var.name_prefix}/ads/${each.key}"
  description             = "Ad platform write credentials for ${each.key} (JSON). Empty until a person stores it. Read only by the ads executor and kill Lambdas."
  recovery_window_in_days = 7
}

output "ads_secret_names" {
  value       = { for k, s in aws_secretsmanager_secret.ads : k => s.name }
  description = "Where a person stores each ad platform credential JSON (empty until then)"
}
