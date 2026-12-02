# Video playback copies. When a video is cataloged, this Lambda makes a browser-friendly MP4 with its
# index at the start (playback/<id>.mp4) and a poster frame (posters/<id>.jpg). The original is never changed.
# Code: services/06-asset-studio/src/playback-lambda.ts (own zip, build/playback.zip). Same database role as
# Asset Studio (frys_studio), which owns the asset_playback table.
#
# ffmpeg comes from a Lambda layer: build it first with `node scripts/build-ffmpeg-layer.mjs`
# (build/ffmpeg-layer.zip, a static Linux arm64 binary, about 25 MB zipped).

variable "ffmpeg_layer_zip" {
  description = "Path to the ffmpeg layer zip made by scripts/build-ffmpeg-layer.mjs."
  type        = string
  default     = "../../build/ffmpeg-layer.zip"
}

resource "aws_lambda_layer_version" "ffmpeg" {
  layer_name               = "${local.name}-ffmpeg"
  description              = "Static ffmpeg for Linux arm64 at /opt/bin/ffmpeg"
  filename                 = var.ffmpeg_layer_zip
  source_code_hash         = filebase64sha256(var.ffmpeg_layer_zip)
  compatible_runtimes      = ["nodejs22.x"]
  compatible_architectures = ["arm64"]
}

resource "aws_lambda_function" "playback" {
  function_name = "${local.name}-playback"
  role          = aws_iam_role.lambda["playback"].arn
  runtime       = "nodejs22.x"
  handler       = "dist/playback-lambda.handler"
  architectures = ["arm64"]
  timeout       = local.lambdas.playback.timeout
  memory_size   = local.lambdas.playback.memory # more memory means more CPU, which is what re-encoding needs
  layers        = [aws_lambda_layer_version.ffmpeg.arn]

  # The source video and the copy both sit in /tmp while ffmpeg runs.
  ephemeral_storage {
    size = 4096
  }

  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256

  environment {
    variables = merge(
      local.lambdas.playback.env,
      { DSQL_ENDPOINT = local.dsql_endpoint, FFMPEG_PATH = "/opt/bin/ffmpeg" },
      local.db_user_env["studio"], # signs in as frys_studio
    )
  }

  depends_on = [aws_cloudwatch_log_group.lambda]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

# Read originals, write the copy and poster under playback/ and posters/ only. Never touches the original.
data "aws_iam_policy_document" "playback_lambda" {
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
      "${aws_s3_bucket.this["library"].arn}/playback/*",
      "${aws_s3_bucket.this["library"].arn}/posters/*",
    ]
  }
}

resource "aws_iam_role_policy" "playback_lambda" {
  name   = "playback"
  role   = aws_iam_role.lambda["playback"].id
  policy = data.aws_iam_policy_document.playback_lambda.json
}

# A video is cataloged -> make its playback copy. Runs after the catalog step, so a failure cannot undo it.
# Retried twice (a re-encode can be long), then kept in the dead-letter queue.
resource "aws_cloudwatch_event_rule" "playback_created" {
  name           = "${local.name}-playback-created"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.catalog"]
    "detail-type" = ["catalog.asset.created"]
    detail        = { media_type = ["video"] }
  })
}

resource "aws_cloudwatch_event_target" "playback_created" {
  rule           = aws_cloudwatch_event_rule.playback_created.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_lambda_function.playback.arn

  retry_policy {
    maximum_retry_attempts       = 2
    maximum_event_age_in_seconds = 3600
  }

  dead_letter_config {
    arn = aws_sqs_queue.events_dlq.arn
  }
}

resource "aws_lambda_permission" "playback_from_events" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.playback.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.playback_created.arn
}
