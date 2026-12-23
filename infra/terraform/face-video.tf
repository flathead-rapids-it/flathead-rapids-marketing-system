# Face scans of videos on their own Lambda and queue (design: .review/face-recognition-design-v2.md, round 3).
#   EventBridge catalog.asset.created (video) --15 min delay--> SQS face-video --> face-video Lambda (ffmpeg, 900 s)
#   nightly sweep (face-scan Lambda)          -------------->  the same queue (videos with no scan yet)
# The Lambda takes a still frame every 3 s (at most 100), scans each like a photo, keeps 3 vectors per person, and removes
# everything it made if it fails. Code: services/06-asset-studio/src/face-video-lambda.ts (same package and database role as Studio).
# The delay lets the playback copy (playback.tf) usually exist first; without it the original is scanned. Idle cost about $0.

locals {
  face_video_name = "${local.name}-face-video"
}

# The ffmpeg layer made in playback.tf, found by name (the newest version): this file then needs no layer zip on the machine that plans it.
data "aws_lambda_layer_version" "ffmpeg" {
  layer_name = "${local.name}-ffmpeg"
}

resource "aws_cloudwatch_log_group" "face_video" {
  name              = "/aws/lambda/${local.face_video_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "face_video" {
  name               = "${local.face_video_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "face_video_logs" {
  role       = aws_iam_role.face_video.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_sqs_queue" "face_video_dlq" {
  name                      = "${local.face_video_name}-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "face_video" {
  name                       = local.face_video_name
  delay_seconds              = 900  # a new video waits 15 minutes, so its playback copy usually exists
  visibility_timeout_seconds = 5400 # six times the Lambda timeout (900 s): a message is not handed out again while a scan runs
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.face_video_dlq.arn
    maxReceiveCount     = 3
  })
}

# EventBridge may put events on this queue, from this one rule only.
data "aws_iam_policy_document" "face_video_queue" {
  statement {
    sid       = "AllowVideoCatalogEvents"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.face_video.arn]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_event_rule.face_video_created.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "face_video" {
  queue_url = aws_sqs_queue.face_video.url
  policy    = data.aws_iam_policy_document.face_video_queue.json
}

resource "aws_cloudwatch_event_rule" "face_video_created" {
  name           = "${local.face_video_name}-created"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.catalog"]
    "detail-type" = ["catalog.asset.created"]
    detail        = { media_type = ["video"] }
  })
}

resource "aws_cloudwatch_event_target" "face_video_created" {
  rule           = aws_cloudwatch_event_rule.face_video_created.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_sqs_queue.face_video.arn

  depends_on = [aws_sqs_queue_policy.face_video]
}

# Rekognition on the one collection, the library bucket (read all, write and delete faces/ crops), the queue, the database.
data "aws_iam_policy_document" "face_video" {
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
    actions   = ["s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion"]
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
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
    resources = [aws_sqs_queue.face_video.arn]
  }
}

resource "aws_iam_role_policy" "face_video" {
  name   = "face-video"
  role   = aws_iam_role.face_video.id
  policy = data.aws_iam_policy_document.face_video.json
}

# The nightly sweep (face-scan Lambda) queues videos that have no scan yet.
resource "aws_iam_role_policy" "face_scan_video_queue" {
  name = "face-video-queue"
  role = aws_iam_role.face_scan.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["sqs:SendMessage"], Resource = aws_sqs_queue.face_video.arn }]
  })
}

resource "aws_lambda_function" "face_video" {
  function_name = local.face_video_name
  role          = aws_iam_role.face_video.arn
  runtime       = "nodejs22.x"
  handler       = "dist/face-video-lambda.handler"
  architectures = ["arm64"]
  timeout       = 900
  memory_size   = 3008 # this account caps Lambda memory at 3008 MB (see reels.tf); more memory is more CPU for ffmpeg and sharp
  layers        = [data.aws_lambda_layer_version.ffmpeg.arn]

  # The video and its frames sit in /tmp while ffmpeg runs.
  ephemeral_storage {
    size = 4096
  }

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      {
        NODE_ENV                    = "production"
        AWS_S3_ASSETS_BUCKET        = aws_s3_bucket.this["library"].bucket
        DSQL_ENDPOINT               = local.dsql_endpoint
        DB_POOL_MAX                 = "2"
        FFMPEG_PATH                 = "/opt/bin/ffmpeg"
        REKOGNITION_FACE_COLLECTION = aws_rekognition_collection.faces.collection_id
        FACE_MONTHLY_CAP_USD        = "20" # the same cap as photos: every scan counts in one ledger
      },
      local.db_user_env["studio"], # signs in as frys_studio
    )
  }

  depends_on = [aws_cloudwatch_log_group.face_video]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_event_source_mapping" "face_video" {
  event_source_arn        = aws_sqs_queue.face_video.arn
  function_name           = aws_lambda_function.face_video.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = 2
  }
}

resource "aws_cloudwatch_metric_alarm" "face_video_dlq" {
  alarm_name          = "${local.face_video_name}-dlq-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.face_video_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}

# ------------------------------------------------------------------ deploy role (GitHub Actions)

data "aws_iam_policy_document" "github_deploy_face_video" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.face_video.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy_face_video" {
  name   = "deploy-face-video"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_face_video.json
}
