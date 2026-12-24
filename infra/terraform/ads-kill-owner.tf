# Break-glass key of the kill Lambda (review L6).
# The kill Lambda accepts {source:"owner_cli"} so the owner can pause everything when Entra is down. The ads web API role may
# invoke the kill Lambda too, so the invoke policy alone cannot prove the caller is the owner: a compromised API could send
# {source:"owner_cli"} and skip the admin check. (A Lambda resource policy cannot narrow this: in one account an identity policy
# alone is enough to invoke.) Now the event must also carry the owner key, held in this secret. ONLY the kill role may read it.
# The web API role has no secret access at all (ads.tf), so it cannot send the right key.
#
# Terraform makes the EMPTY secret. Until the owner stores a key, the owner_cli way is closed (the admin token way still works):
#   openssl rand -hex 32 | tr -d '\n' > /tmp/k && aws secretsmanager put-secret-value --secret-id <name below> --secret-string file:///tmp/k
#   aws lambda invoke --function-name <kill function> --payload '{"source":"owner_cli","owner_key":"<the key>"}' --cli-binary-format raw-in-base64-out out.json
# NOT applied by the pull request that added this file.

resource "aws_secretsmanager_secret" "ads_kill_owner" {
  name                    = "${var.name_prefix}/ads-kill-owner"
  description             = "Owner key for the ads kill Lambda break-glass path (source owner_cli). Empty until the owner stores one. Read only by the kill Lambda."
  recovery_window_in_days = 7
}

data "aws_iam_policy_document" "ads_kill_owner" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.ads_kill_owner.arn]
  }
}

resource "aws_iam_role_policy" "ads_kill_owner" {
  name   = "ads-kill-owner"
  role   = aws_iam_role.ads_kill.id
  policy = data.aws_iam_policy_document.ads_kill_owner.json
}

locals {
  ads_kill_owner_env = { ADS_KILL_OWNER_SECRET = aws_secretsmanager_secret.ads_kill_owner.name }
}

output "ads_kill_owner_secret_name" {
  value       = aws_secretsmanager_secret.ads_kill_owner.name
  description = "Where the owner stores the break-glass key of the kill Lambda (empty until then)"
}
