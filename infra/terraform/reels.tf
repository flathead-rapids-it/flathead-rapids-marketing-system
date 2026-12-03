# Reels. Two functions and a queue, all pay-per-use (idle cost about $0).
#   reel-render : makes the 1080x1920 MP4 (ffmpeg layer from playback.tf). Code: services/06-asset-studio/src/reel-lambda.ts
#                 (same code package and DB role frys_studio as Asset Studio). Started by EventBridge 'studio.reel.requested'.
#   reel-poller : waits for Instagram/Facebook to finish processing a Reel, then publishes it. SQS-driven.
#                 Code: services/08-channel-publisher/src/reel-poller-lambda.ts (same DB role frys_publisher as the Publisher).
# The web routes need nothing new: API Gateway already sends /studio/v1/{proxy+}, /publisher/v1/{proxy+} and
# /campaigns/v1/{proxy+} to the three API Lambdas, so new Express routes are reachable once the code is deployed.
# Nothing here creates a secret. The beat analyzer is in beat.tf.

locals {
  reel_render_name = "${local.name}-reel-render"
  reel_poller_name = "${local.name}-reel-poller"
}

# ------------------------------------------------------------------ render

resource "aws_cloudwatch_log_group" "reel_render" {
  name              = "/aws/lambda/${local.reel_render_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "reel_render" {
  name               = "${local.reel_render_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "reel_render_logs" {
  role       = aws_iam_role.reel_render.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Read library files (originals and story variants). Write only reels/*. Delete nothing.
data "aws_iam_policy_document" "reel_render" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/*"]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/reels/*"]
  }
  statement {
    actions   = ["sqs:SendMessage"] # failed async runs land in the render DLQ
    resources = [aws_sqs_queue.reel_render_dlq.arn]
  }
}

resource "aws_iam_role_policy" "reel_render" {
  name   = "reel-render"
  role   = aws_iam_role.reel_render.id
  policy = data.aws_iam_policy_document.reel_render.json
}

resource "aws_sqs_queue" "reel_render_dlq" {
  name                      = "${local.reel_render_name}-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_lambda_function" "reel_render" {
  function_name = local.reel_render_name
  role          = aws_iam_role.reel_render.arn
  runtime       = "nodejs22.x"
  handler       = "dist/reel-lambda.handler"
  architectures = ["arm64"]
  timeout       = 900
  # shortcut: 3008 MB, not the 6144 the plan wants. This account has the 10-concurrency starter limit, and such accounts
  # cap Lambda memory at 3008 MB (the playback Lambda sits at that value; UNVERIFIED, from AWS docs memory). Raise after
  # the Service Quotas increase and after measuring a real render.
  memory_size = 3008
  layers      = [aws_lambda_layer_version.ffmpeg.arn]

  # Source clip, filter inputs and the output sit in /tmp while ffmpeg runs.
  ephemeral_storage {
    size = 6144
  }

  # shortcut: no reserved_concurrent_executions. The account limit is 10 and AWS keeps 10 unreserved, so any
  # reservation fails on apply (checked with get-account-settings on 2026-12-02). Cap renders in Studio code
  # (per-user rate limit). When the limit is raised in Service Quotas, set this to 2.

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      { NODE_ENV = "production", AWS_S3_ASSETS_BUCKET = aws_s3_bucket.this["library"].bucket, DSQL_ENDPOINT = local.dsql_endpoint, FFMPEG_PATH = "/opt/bin/ffmpeg", DB_POOL_MAX = "1" },
      local.db_user_env["studio"], # signs in as frys_studio
    )
  }

  depends_on = [aws_cloudwatch_log_group.reel_render]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# EventBridge already retries delivery. After that Lambda would re-run a failed 15-minute render
# twice by default; one retry is enough, and a render that still fails goes to the DLQ.
resource "aws_lambda_function_event_invoke_config" "reel_render" {
  function_name                = aws_lambda_function.reel_render.function_name
  maximum_retry_attempts       = 1
  maximum_event_age_in_seconds = 3600

  destination_config {
    on_failure {
      destination = aws_sqs_queue.reel_render_dlq.arn
    }
  }
}

# Studio asks for a render -> render it. Source and detail-type match services/06-asset-studio/src/app.ts.
resource "aws_cloudwatch_event_rule" "reel_requested" {
  name           = "${local.name}-reel-requested"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.asset-studio"]
    "detail-type" = ["studio.reel.requested"]
  })
}

resource "aws_cloudwatch_event_target" "reel_requested" {
  rule           = aws_cloudwatch_event_rule.reel_requested.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_lambda_function.reel_render.arn

  retry_policy {
    maximum_retry_attempts       = 2
    maximum_event_age_in_seconds = 3600
  }

  dead_letter_config {
    arn = aws_sqs_queue.events_dlq.arn
  }
}

resource "aws_lambda_permission" "reel_render_from_events" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.reel_render.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.reel_requested.arn
}

# The Studio web API cleans up reels when a source asset is purged (purgeReelsFor). It already reads the whole library.
data "aws_iam_policy_document" "studio_reels" {
  statement {
    actions   = ["s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/reels/*"]
  }
}

resource "aws_iam_role_policy" "studio_reels" {
  name   = "reels"
  role   = aws_iam_role.api["studio"].id
  policy = data.aws_iam_policy_document.studio_reels.json
}

# Track copies (audio/<track id>): the Publisher stores a Meta preview file when a track is chosen, the render Lambda reads it
# (it already reads the whole library) to make the preview with music, and Studio deletes it with the last Reel that uses it.
data "aws_iam_policy_document" "studio_track_copies" {
  statement {
    actions   = ["s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["library"].arn}/audio/*"]
  }
}

resource "aws_iam_role_policy" "studio_track_copies" {
  name   = "track-copies"
  role   = aws_iam_role.api["studio"].id
  policy = data.aws_iam_policy_document.studio_track_copies.json
}

data "aws_iam_policy_document" "publisher_track_copies" {
  statement {
    actions   = ["s3:PutObject", "s3:GetObject"] # GetObject lets HeadObject tell "stored" from "not stored"
    resources = ["${aws_s3_bucket.this["library"].arn}/audio/*"]
  }
}

resource "aws_iam_role_policy" "publisher_track_copies" {
  name   = "track-copies"
  role   = aws_iam_role.api["publisher"].id
  policy = data.aws_iam_policy_document.publisher_track_copies.json
}

# ------------------------------------------------------------------ poller and queue

# One message per Reel being processed. The poller re-sends it with a delay until Meta is done (SQS delay max 900 s).
resource "aws_sqs_queue" "reel_poll_dlq" {
  name                      = "${local.reel_poller_name}-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "reel_poll" {
  name                       = "${local.reel_poller_name}-queue"
  visibility_timeout_seconds = 120 # twice the poller timeout
  message_retention_seconds  = 86400
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.reel_poll_dlq.arn
    maxReceiveCount     = 3
  })
}

resource "aws_cloudwatch_log_group" "reel_poller" {
  name              = "/aws/lambda/${local.reel_poller_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "reel_poller" {
  name               = "${local.reel_poller_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "reel_poller_logs" {
  role       = aws_iam_role.reel_poller.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Same secrets as the Publisher web API: the Meta token and the scheduler key (to tell the Planner the result).
# No S3 access: Meta fetches the file through a link the Publisher signed.
data "aws_iam_policy_document" "reel_poller" {
  statement {
    actions   = [local.dsql_connect_action]
    resources = [aws_dsql_cluster.main.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = values(merge(local.service_secrets["publisher"], local.scheduler_secrets["publisher"]))
  }
  statement {
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility", "sqs:SendMessage"]
    resources = [aws_sqs_queue.reel_poll.arn]
  }
}

resource "aws_iam_role_policy" "reel_poller" {
  name   = "reel-poller"
  role   = aws_iam_role.reel_poller.id
  policy = data.aws_iam_policy_document.reel_poller.json
}

resource "aws_lambda_function" "reel_poller" {
  function_name = local.reel_poller_name
  role          = aws_iam_role.reel_poller.arn
  runtime       = "nodejs22.x"
  handler       = "dist/reel-poller-lambda.handler"
  architectures = ["arm64"]
  timeout       = 60
  memory_size   = 512

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      local.api_env["publisher"], # Meta ids, Planner URL, SECRET_ARNS, DB user frys_publisher
      { DB_POOL_MAX = "1", REEL_POLL_QUEUE_URL = aws_sqs_queue.reel_poll.url },
    )
  }

  depends_on = [aws_cloudwatch_log_group.reel_poller]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_event_source_mapping" "reel_poller" {
  event_source_arn = aws_sqs_queue.reel_poll.arn
  function_name    = aws_lambda_function.reel_poller.arn
  batch_size       = 1
}

# The Publisher web API starts a poll after it creates the Reel container.
data "aws_iam_policy_document" "publisher_reels" {
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.reel_poll.arn]
  }
}

resource "aws_iam_role_policy" "publisher_reels" {
  name   = "reels"
  role   = aws_iam_role.api["publisher"].id
  policy = data.aws_iam_policy_document.publisher_reels.json
}

# The Publisher API learns the queue address (REEL_POLL_QUEUE_URL) and the analyzer name (BEAT_FUNCTION_NAME)
# from service_env.publisher in service_config.tf.

# ------------------------------------------------------------------ deploy role (GitHub Actions)

# Lets the Deploy Lambdas workflow update the two new functions. Separate policy, so github_oidc.tf is untouched.
data "aws_iam_policy_document" "github_deploy_reels" {
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
    resources = [aws_lambda_function.reel_render.arn, aws_lambda_function.reel_poller.arn]
  }
}

resource "aws_iam_role_policy" "github_deploy_reels" {
  name   = "deploy-reels"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.github_deploy_reels.json
}
