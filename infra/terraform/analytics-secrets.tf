# Measurement M5: credentials for platforms after Meta. Terraform makes the EMPTY secret only; a person stores the value
# from their own terminal, so it never enters Terraform state, git or chat (same pattern as meta_token in secrets.tf).
#
# YouTube: JSON {"client_id": "...", "client_secret": "...", "refresh_token": "..."} for an OAuth client with the
# scope https://www.googleapis.com/auth/yt-analytics.readonly (read only). Store it with:
#   aws secretsmanager put-secret-value --secret-id <youtube_oauth_secret_name output> --secret-string file://youtube-oauth.json
#
# Nothing reads this secret yet: the collector Lambda has no permission or SECRET_ARNS entry for it, and
# meas_platform.enabled stays false for youtube. Turning YouTube on is a later, separate change.
resource "aws_secretsmanager_secret" "youtube_oauth" {
  name                    = "${local.name}/channels/youtube-oauth"
  description             = "YouTube Analytics read-only OAuth client and refresh token (JSON), for the measurement collector"
  recovery_window_in_days = 7
}

output "youtube_oauth_secret_name" {
  value       = aws_secretsmanager_secret.youtube_oauth.name
  description = "Where a person stores the YouTube OAuth JSON (empty until then)"
}
