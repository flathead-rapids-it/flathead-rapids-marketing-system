# Creative renders (ad videos now, ad images in V2) on their own Lambda behind a queue.
#   Studio API --PutEvents 'studio.creative.requested'--> EventBridge rule --> SQS creatives --> creative-render Lambda (ffmpeg layer)
# The queue is what caps concurrency: the event source mapping runs at most 2 jobs at once (SQS allows 2 as the lowest cap).
# An account limit of 10 leaves no room for reserved concurrency (see reels.tf), and code in the sender cannot cap runs across events.
# Retries are off. A job records its own failure on its creative_variants row and returns, so a failed ffmpeg run is never repeated by the queue.
# The queue redelivers only when a run was throttled or timed out, up to 5 times, then the message goes to the DLQ.
# Code: services/06-asset-studio/src/creative-lambda.ts (same package, database role frys_studio and ffmpeg layer as the Reel render).
# Apply order: see .review/creative-V3a-handover.md. Nothing here creates a secret.

locals {
  creative_render_name = "${local.name}-creative-render"
}

resource "aws_cloudwatch_log_group" "creative_render" {
  name              = "/aws/lambda/${local.creative_render_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "creative_render" {
  name               = "${local.creative_render_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "creative_render_logs" {
  role       = aws_iam_role.creative_render.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_sqs_queue" "creative_render_dlq" {
  name                      = "${local.creative_render_name}-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "creative_render" {
  name                       = local.creative_render_name
  visibility_timeout_seconds = 5400 # six times the Lambda timeout: a message is not handed out again while a render runs
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.creative_render_dlq.arn
    maxReceiveCount     = 5 # AWS advises at least 5 when Lambda can throttle: a throttled receive counts
  })
}

# EventBridge may put events on this queue, from this one rule only.
data "aws_iam_policy_document" "creative_render_queue" {
  statement {
    sid       = "AllowCreativeEvents"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.creative_render.arn]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_event_rule.creative_requested.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "creative_render" {
  queue_url = aws_sqs_queue.creative_render.url
  policy    = data.aws_iam_policy_document.creative_render_queue.json
}

# Source and detail-type match services/06-asset-studio/src/app.ts and creative-render/jobs.ts.
resource "aws_cloudwatch_event_rule" "creative_requested" {
  name           = "${local.name}-creative-requested"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.asset-studio"]
    "detail-type" = ["studio.creative.requested"]
  })
}

resource "aws_cloudwatch_event_target" "creative_requested" {
  rule           = aws_cloudwatch_event_rule.creative_requested.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_sqs_queue.creative_render.arn

  depends_on = [aws_sqs_queue_policy.creative_render]
}

# Read library files (the Reel and its clean copy). Write creatives/* (the variants) and reels/* (the clean Reel the existing renderer
# makes). Delete nothing. The database role frys_studio is tied to this role by scripts/db-roles.mjs (extraRoles 'creative-render-lambda').
data "aws_iam_policy_document" "creative_render" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]
  }
  statement {
    actions = ["s3:PutObject"]
    resources = [
      "${aws_s3_bucket.this["library"].arn}/creatives/*",
      "${aws_s3_bucket.this["library"].arn}/reels/*",
    ]
  }
  statement {
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
    resources = [aws_sqs_queue.creative_render.arn]
  }
}

resource "aws_iam_role_policy" "creative_render" {
  name   = "creative-render"
  role   = aws_iam_role.creative_render.id
  policy = data.aws_iam_policy_document.creative_render.json
}

resource "aws_lambda_function" "creative_render" {
  function_name = local.creative_render_name
  role          = aws_iam_role.creative_render.arn
  runtime       = "nodejs22.x"
  handler       = "dist/creative-lambda.handler"
  architectures = ["arm64"]
  timeout       = 900
  memory_size   = 3008                                       # this account caps Lambda memory at 3008 MB (see reels.tf); raise after the quota increase and a measured render
  layers        = [data.aws_lambda_layer_version.ffmpeg.arn] # declared in face-video.tf; the same layer the Reel render uses

  # The clean master, the encoded variant and the poster sit in /tmp while ffmpeg runs. A new function does not inherit reel-render's 6 GB.
  ephemeral_storage {
    size = 6144
  }

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      { NODE_ENV = "production", AWS_S3_ASSETS_BUCKET = aws_s3_bucket.this["library"].bucket, DSQL_ENDPOINT = local.dsql_endpoint, FFMPEG_PATH = "/opt/bin/ffmpeg", DB_POOL_MAX = "1" },
      local.db_user_env["studio"], # signs in as frys_studio
    )
  }

  depends_on = [aws_cloudwatch_log_group.creative_render]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# Belt and braces: if anything ever invokes the function directly (async), it is not repeated. The queue path does not use this.
resource "aws_lambda_function_event_invoke_config" "creative_render" {
  function_name                = aws_lambda_function.creative_render.function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 3600
}

resource "aws_lambda_event_source_mapping" "creative_render" {
  event_source_arn        = aws_sqs_queue.creative_render.arn
  function_name           = aws_lambda_function.creative_render.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = 2
  }
}

resource "aws_cloudwatch_metric_alarm" "creative_render_dlq" {
  alarm_name          = "${local.creative_render_name}-dlq-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.creative_render_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}

# ------------------------------------------------------------------ deploy role (GitHub Actions)

data "aws_iam_policy_document" "github_deploy_creative_render" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.creative_render.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy_creative_render" {
  name   = "deploy-creative-render"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_creative_render.json
}
