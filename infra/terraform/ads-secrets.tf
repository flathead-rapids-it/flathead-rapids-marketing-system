# Ads (slice A3): credentials for writing paid ads. Terraform makes the EMPTY secret only; a person stores the value
# from their own terminal, so it never enters Terraform state, git or chat (same pattern as meta_token in secrets.tf):
#   aws secretsmanager put-secret-value --secret-id frys/ads/<platform> --secret-string file://<platform>.json
#
# Names are the naming contract (docs/ads-naming.md). They do NOT carry the environment: one set per account.
# These are NOT the organic or the read-only measurement credentials. A leaked organic token must not be able to spend.
# Only the ads executor and the ads kill Lambda may read them (ads.tf). The ads web API has no read on them.
#
# Shapes (names only):
#   meta    {system_user_token, ad_account_id}     token scope ads_management; a NEW system-user token
#   google  {client_id, client_secret, refresh_token, login_customer_id, customer_id}   (no developer token, see review 1.2)
#   tiktok  {app_id, secret, access_token, advertiser_id}
#   x       {consumer_key, consumer_secret, access_token, access_secret, account_id}
#   amazon  {client_id, client_secret, refresh_token, profile_id}   (built only if the owner says yes to DSP)

locals {
  ads_platforms = toset(["meta", "google", "tiktok", "x", "amazon"])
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
