# Measurement collector (M2). Code: services/10-analytics/src/collector-lambda.ts and src/collector/**.
#
#   analytics-collector : reads Facebook and Instagram insights and writes meas_* rows. Signs in to the database as
#                         frys_analytics (the analytics-api role; scripts/lib/db-roles.mjs maps this Lambda's IAM role to it).
#   EventBridge Scheduler: "tick" every 30 minutes, "account_daily" at 10:00 UTC (3 or 4 AM Denver).
#   measure-raw bucket  : one private bucket for the raw Meta answers (no CloudFront, no versioning, 400-day expiry).
#                         A separate bucket, not a prefix of the versioned library bucket (plan review finding 3).
#
# The collector makes no Meta call while meas_platform.enabled is false (the default for both platforms).
# The Meta token is read from the existing secret. The Publisher is still the only function that can WRITE to Meta:
# this Lambda only issues GET requests, but it holds the same token until a read-only token exists (design question 3).

locals {
  analytics_collector_name = "${local.name}-analytics-collector"
}

# ------------------------------------------------------------------ raw payload bucket

resource "aws_s3_bucket" "measure_raw" {
  bucket = "${local.name}-measure-raw-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "measure_raw" {
  bucket                  = aws_s3_bucket.measure_raw.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "measure_raw" {
  bucket = aws_s3_bucket.measure_raw.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "measure_raw" {
  bucket = aws_s3_bucket.measure_raw.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

data "aws_iam_policy_document" "measure_raw_tls" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.measure_raw.arn, "${aws_s3_bucket.measure_raw.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "measure_raw" {
  bucket     = aws_s3_bucket.measure_raw.id
  policy     = data.aws_iam_policy_document.measure_raw_tls.json
  depends_on = [aws_s3_bucket_public_access_block.measure_raw]
}

resource "aws_s3_bucket_lifecycle_configuration" "measure_raw" {
  bucket = aws_s3_bucket.measure_raw.id
  rule {
    id     = "expire-raw-after-400-days"
    status = "Enabled"
    filter {
      prefix = "measure-raw/"
    }
    expiration {
      days = 400
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

# ------------------------------------------------------------------ the Lambda

resource "aws_cloudwatch_log_group" "analytics_collector" {
  name              = "/aws/lambda/${local.analytics_collector_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "analytics_collector" {
  name               = "${local.analytics_collector_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "analytics_collector_logs" {
  role       = aws_iam_role.analytics_collector.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "analytics_collector" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.meta_token.arn]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.measure_raw.arn}/measure-raw/*"]
  }
}

resource "aws_iam_role_policy" "analytics_collector" {
  name   = "analytics-collector"
  role   = aws_iam_role.analytics_collector.id
  policy = data.aws_iam_policy_document.analytics_collector.json
}

resource "aws_lambda_function" "analytics_collector" {
  function_name = local.analytics_collector_name
  role          = aws_iam_role.analytics_collector.arn
  runtime       = "nodejs22.x"
  handler       = "dist/collector-lambda.handler"
  architectures = ["arm64"]
  timeout       = 300 # the tick stops starting objects after 240 s
  memory_size   = 256

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  # No reserved concurrency: a new account may not allow it. Overlapping runs are safe anyway: each object is claimed
  # with a conditional update, and rows are keyed by schedule slot (ON CONFLICT DO NOTHING).
  environment {
    variables = merge(
      local.api_common_env,           # DSQL endpoint and the common settings (not AWS_REGION: Lambda sets it)
      local.db_user_env["analytics"], # DSQL_USER = frys_analytics
      {
        DB_POOL_MAX               = "1"
        SECRET_ARNS               = jsonencode({ META_SYSTEM_USER_TOKEN = aws_secretsmanager_secret.meta_token.arn })
        META_PAGE_ID              = var.meta_page_id
        META_IG_USER_ID           = var.meta_ig_user_id
        META_GRAPH_VERSION        = var.meta_graph_version
        MEASURE_BACKFILL_DAYS     = tostring(var.measure_backfill_days)
        META_TOKEN_SECRET_NAME    = aws_secretsmanager_secret.meta_token.name # a name only; stored as credential_ref
        AWS_S3_MEASURE_RAW_BUCKET = aws_s3_bucket.measure_raw.bucket
      }
    )
  }

  depends_on = [aws_cloudwatch_log_group.analytics_collector]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# The Publisher API and the Reel poller may start this one function (action link_published, async, no Meta call).
# Built from the name, so it works before the function exists.
data "aws_iam_policy_document" "publisher_link_published" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:${var.aws_region}:${local.account_id}:function:${local.analytics_collector_name}"]
  }
}

resource "aws_iam_role_policy" "publisher_link_published" {
  name   = "analytics-link-published"
  role   = aws_iam_role.api["publisher"].id
  policy = data.aws_iam_policy_document.publisher_link_published.json
}

resource "aws_iam_role_policy" "reel_poller_link_published" {
  name   = "analytics-link-published"
  role   = aws_iam_role.reel_poller.id
  policy = data.aws_iam_policy_document.publisher_link_published.json
}

# ------------------------------------------------------------------ schedule

resource "aws_scheduler_schedule_group" "analytics" {
  name = "${local.name}-analytics"
}

resource "aws_iam_role" "analytics_scheduler" {
  name               = "${local.analytics_collector_name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "analytics_scheduler" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.analytics_collector.arn]
  }
}

resource "aws_iam_role_policy" "analytics_scheduler" {
  name   = "invoke-collector"
  role   = aws_iam_role.analytics_scheduler.id
  policy = data.aws_iam_policy_document.analytics_scheduler.json
}

resource "aws_scheduler_schedule" "analytics_tick" {
  name                = "${local.analytics_collector_name}-tick"
  group_name          = aws_scheduler_schedule_group.analytics.name
  schedule_expression = "rate(30 minutes)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.analytics_collector.arn
    role_arn = aws_iam_role.analytics_scheduler.arn
    input    = jsonencode({ action = "tick" })
    retry_policy {
      maximum_retry_attempts = 0 # the next tick is the retry
    }
  }
}

resource "aws_scheduler_schedule" "analytics_daily" {
  name                = "${local.analytics_collector_name}-daily"
  group_name          = aws_scheduler_schedule_group.analytics.name
  schedule_expression = "cron(0 10 * * ? *)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.analytics_collector.arn
    role_arn = aws_iam_role.analytics_scheduler.arn
    input    = jsonencode({ action = "account_daily" })
    retry_policy {
      maximum_retry_attempts = 1
    }
  }
}

# Feed, Reels and Page posts are listed every 6 hours (scope "posts"). Instagram Stories live 24 hours, so their edge has its
# own hourly rule below. No Meta call while a platform is disabled.
resource "aws_scheduler_schedule" "analytics_discover" {
  name                = "${local.analytics_collector_name}-discover"
  group_name          = aws_scheduler_schedule_group.analytics.name
  schedule_expression = "rate(6 hours)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.analytics_collector.arn
    role_arn = aws_iam_role.analytics_scheduler.arn
    input    = jsonencode({ action = "discover", scope = "posts" })
    retry_policy {
      maximum_retry_attempts = 1
    }
  }
}

resource "aws_scheduler_schedule" "analytics_discover_stories" {
  name                = "${local.analytics_collector_name}-discover-stories"
  group_name          = aws_scheduler_schedule_group.analytics.name
  schedule_expression = "rate(1 hour)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.analytics_collector.arn
    role_arn = aws_iam_role.analytics_scheduler.arn
    input    = jsonencode({ action = "discover", scope = "stories" })
    retry_policy {
      maximum_retry_attempts = 1
    }
  }
}

# ------------------------------------------------------------------ alarms (no notification target exists yet)
# They show in the CloudWatch console. Add an SNS action when the project has a topic.

resource "aws_cloudwatch_metric_alarm" "analytics_collector_silent" {
  alarm_name          = "${local.analytics_collector_name}-no-ticks-3h"
  alarm_description   = "The collector Lambda was not invoked for 3 hours (the tick runs every 30 minutes)."
  namespace           = "AWS/Lambda"
  metric_name         = "Invocations"
  dimensions          = { FunctionName = aws_lambda_function.analytics_collector.function_name }
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
}

resource "aws_cloudwatch_metric_alarm" "analytics_collector_errors" {
  alarm_name          = "${local.analytics_collector_name}-errors"
  alarm_description   = "The collector Lambda failed (a crash, not a Meta error: those are stored per object)."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.analytics_collector.function_name }
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}

# ------------------------------------------------------------------ deploy role (GitHub Actions)

data "aws_iam_policy_document" "github_deploy_analytics_collector" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.analytics_collector.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy_analytics_collector" {
  name   = "deploy-analytics-collector"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_analytics_collector.json
}
