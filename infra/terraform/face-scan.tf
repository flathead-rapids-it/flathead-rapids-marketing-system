# Face scans on their own Lambda and queue (design: .review/face-recognition-design-v2.md, review B1).
#   Studio (API Lambda, 29 s)  --SQS {asset_id}-->  face-scan Lambda (300 s)  -->  Rekognition, DSQL (frys_studio), crops under faces/
#   EventBridge, nightly                          -->  the same Lambda in sweep mode: finds photos with no scan and queues them.
# Code: services/06-asset-studio/src/face-scan-lambda.ts (same package and database role as Asset Studio).
# Idle cost about $0. Until this is applied, Studio scans inline with a 20 s cap (face-queue.ts) and the sweep does not run.

locals {
  face_scan_name = "${local.name}-face-scan"
}

resource "aws_cloudwatch_log_group" "face_scan" {
  name              = "/aws/lambda/${local.face_scan_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "face_scan" {
  name               = "${local.face_scan_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "face_scan_logs" {
  role       = aws_iam_role.face_scan.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_sqs_queue" "face_scan_dlq" {
  name                      = "${local.face_scan_name}-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "face_scan" {
  name                       = local.face_scan_name
  visibility_timeout_seconds = 1800 # six times the Lambda timeout (300 s), so a message is not handed out again while a scan runs
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.face_scan_dlq.arn
    maxReceiveCount     = 3
  })
}

# Only Rekognition on the one collection, the library bucket (read all, write and delete faces/ crops), the queue.
data "aws_iam_policy_document" "face_scan" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["rekognition:IndexFaces", "rekognition:SearchFaces", "rekognition:DeleteFaces"]
    resources = [aws_rekognition_collection.faces.arn]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]
  }
  statement {
    actions   = ["s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion"] # versions: see faces.tf
    resources = ["${aws_s3_bucket.this["library"].arn}/faces/*"]
  }
  statement {
    actions   = ["s3:ListBucketVersions"]
    resources = [aws_s3_bucket.this["library"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["faces/*"]
    }
  }
  statement {
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:SendMessage"]
    resources = [aws_sqs_queue.face_scan.arn]
  }
}

resource "aws_iam_role_policy" "face_scan" {
  name   = "face-scan"
  role   = aws_iam_role.face_scan.id
  policy = data.aws_iam_policy_document.face_scan.json
}

resource "aws_lambda_function" "face_scan" {
  function_name = local.face_scan_name
  role          = aws_iam_role.face_scan.arn
  runtime       = "nodejs22.x"
  handler       = "dist/face-scan-lambda.handler"
  architectures = ["arm64"]
  timeout       = 300
  memory_size   = 1024 # sharp makes the crops

  # shortcut: no reserved_concurrent_executions (this account's limit is 10 and AWS keeps 10 unreserved, see reels.tf).
  # The queue's maximum_concurrency below caps scans at 2 at a time instead.

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      {
        NODE_ENV                    = "production"
        AWS_S3_ASSETS_BUCKET        = aws_s3_bucket.this["library"].bucket
        DSQL_ENDPOINT               = local.dsql_endpoint
        DB_POOL_MAX                 = "2"
        REKOGNITION_FACE_COLLECTION = aws_rekognition_collection.faces.collection_id
        FACE_SCAN_QUEUE_URL         = aws_sqs_queue.face_scan.url
        FACE_VIDEO_QUEUE_URL        = aws_sqs_queue.face_video.url # the nightly sweep queues videos here (face-video.tf)
        # The monthly cap for ALL face scans (live, sweep, backfill), USD. Raising it is a deploy-time choice by the owner.
        FACE_MONTHLY_CAP_USD = "20"
      },
      local.db_user_env["studio"], # signs in as frys_studio
    )
  }

  depends_on = [aws_cloudwatch_log_group.face_scan]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_event_source_mapping" "face_scan" {
  event_source_arn        = aws_sqs_queue.face_scan.arn
  function_name           = aws_lambda_function.face_scan.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = 2
  }
}

# Nightly sweep, 04:00 UTC.
resource "aws_cloudwatch_event_rule" "face_scan_sweep" {
  name                = "${local.face_scan_name}-sweep"
  schedule_expression = "cron(0 4 * * ? *)"
}

resource "aws_cloudwatch_event_target" "face_scan_sweep" {
  rule = aws_cloudwatch_event_rule.face_scan_sweep.name
  arn  = aws_lambda_function.face_scan.arn
}

resource "aws_lambda_permission" "face_scan_sweep" {
  statement_id  = "AllowEventBridgeSweep"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.face_scan.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.face_scan_sweep.arn
}

# A scan that keeps failing lands in the dead-letter queue. The alarm has no action yet: it shows in the CloudWatch console.
resource "aws_cloudwatch_metric_alarm" "face_scan_dlq" {
  alarm_name          = "${local.face_scan_name}-dlq-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.face_scan_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}

# ------------------------------------------------------------------ deploy role (GitHub Actions)

data "aws_iam_policy_document" "github_deploy_face_scan" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.face_scan.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy_face_scan" {
  name   = "deploy-face-scan"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_face_scan.json
}
