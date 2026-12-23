# Settings each service needs: plain values, and secrets (read at start-up from
# Secrets Manager by @frys/lambda-http, never stored in Lambda settings).

locals {
  common_env = {
    NODE_ENV            = "production"
    AWS_REGION          = var.aws_region
    AWS_EVENTBRIDGE_BUS = aws_cloudwatch_event_bus.main.name
    DSQL_ENDPOINT       = local.dsql_endpoint
    ENTRA_TENANT_ID     = var.entra_tenant_id
    ENTRA_CLIENT_ID     = var.entra_client_id
  }

  service_env = {
    # Settings > Users and roles (docs/users-and-roles.md). All empty or off until the owner has made the separate
    # Entra app registration, so the screen says "Not connected" and nothing else changes.
    identity = {
      GRAPH_CLIENT_ID     = var.roles_graph_client_id
      GRAPH_AUTH          = var.roles_graph_auth
      ROLES_WRITE_ENABLED = tostring(var.roles_write_enabled)
    }
    ingest = {
      AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
      AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
      # Upload identity. Off until the email sender is verified (docs/upload-identity.md).
      REQUIRE_VERIFIED_CONTACT = tostring(var.require_verified_contact)
      UPLOAD_FROM_EMAIL        = var.upload_sender_email
      SMS_ENABLED              = tostring(var.sms_enabled)
      SMS_ORIGINATION_IDENTITY = var.sms_origination_identity
    }
    guard = {
      AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
      AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
      REKOGNITION_THRESHOLD    = tostring(var.rekognition_threshold)
    }
    consent = {}
    catalog = {
      AWS_S3_STAGING_BUCKET      = aws_s3_bucket.this["staging"].bucket
      AWS_S3_ASSETS_BUCKET       = aws_s3_bucket.this["library"].bucket
      AWS_CLOUDFRONT_DOMAIN      = aws_cloudfront_distribution.library.domain_name
      AWS_CLOUDFRONT_KEY_PAIR_ID = var.cloudfront_public_key_pem == "" ? "" : aws_cloudfront_public_key.signing[0].id
    }
    studio = {
      AWS_S3_ASSETS_BUCKET        = aws_s3_bucket.this["library"].bucket
      REKOGNITION_FACE_COLLECTION = aws_rekognition_collection.faces.collection_id # faces.tf
      FACE_SCAN_QUEUE_URL         = aws_sqs_queue.face_scan.url                    # face-scan.tf
      MAIL_API_URL                = "${aws_apigatewayv2_api.main.api_endpoint}/mail/v1" # people check on attach (people-check.ts)
    }
    planner = {
      # The planner calls these with the caller's own token.
      STUDIO_API_URL    = "${aws_apigatewayv2_api.main.api_endpoint}/studio/v1"
      PUBLISHER_API_URL = "${aws_apigatewayv2_api.main.api_endpoint}/publisher/v1"
      ANALYTICS_API_URL = "${aws_apigatewayv2_api.main.api_endpoint}/analytics/v1" # the objective scorecard asks Analytics for numbers
    }
    analytics = {}             # The web API needs nothing. The collector Lambda has its own settings (analytics-collector.tf).
    mail      = local.mail_env # mail.tf; the three mail worker Lambdas get the same settings
    publisher = {
      # Plain settings, not secrets. The token is in service_secrets below.
      PLANNER_API_URL      = "${aws_apigatewayv2_api.main.api_endpoint}/campaigns/v1"
      AWS_S3_ASSETS_BUCKET = aws_s3_bucket.this["library"].bucket
      META_PAGE_ID         = var.meta_page_id
      META_IG_USER_ID      = var.meta_ig_user_id
      META_GRAPH_VERSION   = var.meta_graph_version
      REEL_POLL_QUEUE_URL  = aws_sqs_queue.reel_poll.url # reels.tf
      BEAT_FUNCTION_NAME   = local.beat_function_name    # beat.tf
      # A post that goes live tells the collector at once, so Analytics links it to its item (action link_published).
      ANALYTICS_COLLECTOR_FUNCTION_NAME = local.analytics_collector_name # analytics-collector.tf
    }
  }

  service_secrets = {
    # Only read when roles_graph_auth = "secret". Empty until the owner stores the value (docs/users-and-roles.md).
    identity = {
      GRAPH_CLIENT_SECRET = aws_secretsmanager_secret.graph_client_secret.arn
    }
    ingest = {
      INGEST_WEBHOOK_SECRET  = aws_secretsmanager_secret.ingest_webhook.arn
      UPLOAD_IDENTITY_SECRET = aws_secretsmanager_secret.upload_identity.arn
    }
    guard   = {}
    consent = {}
    catalog = {
      AWS_CLOUDFRONT_PRIVATE_KEY = aws_secretsmanager_secret.cloudfront_private_key.arn
    }
    studio    = {}
    planner   = {}
    analytics = {}
    # The unsubscribe-token key (current and previous, JSON {"kid","key"}), see mail.tf. Only the mail API reads both.
    mail = {
      MAIL_TOKEN_KEY          = aws_secretsmanager_secret.mail_token_key.arn
      MAIL_TOKEN_KEY_PREVIOUS = aws_secretsmanager_secret.mail_token_key_previous.arn
    }
    # Only the publisher web API may read the Meta token. The reel poller and the analytics collector Lambda read it too:
    # their roles are in reels.tf and analytics-collector.tf.
    publisher = {
      META_SYSTEM_USER_TOKEN = aws_secretsmanager_secret.meta_token.arn
    }
  }
}
