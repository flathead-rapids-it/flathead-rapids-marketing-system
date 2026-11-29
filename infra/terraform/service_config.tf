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
    identity = {
      ALLOWED_REDIRECT_URIS = var.allowed_redirect_uris
      SERVICE_BASE_URL      = "${aws_apigatewayv2_api.main.api_endpoint}/identity/v1"
    }
    ingest = {
      AWS_S3_QUARANTINE_BUCKET = aws_s3_bucket.this["quarantine"].bucket
      AWS_S3_STAGING_BUCKET    = aws_s3_bucket.this["staging"].bucket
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
  }

  service_secrets = {
    identity = {
      ENTRA_CLIENT_SECRET = aws_secretsmanager_secret.entra_client_secret.arn
    }
    ingest = {
      INGEST_WEBHOOK_SECRET = aws_secretsmanager_secret.ingest_webhook.arn
    }
    guard   = {}
    consent = {}
    catalog = {
      AWS_CLOUDFRONT_PRIVATE_KEY = aws_secretsmanager_secret.cloudfront_private_key.arn
    }
  }
}
