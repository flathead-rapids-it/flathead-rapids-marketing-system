resource "aws_cloudwatch_event_bus" "main" {
  name = "${local.name}-events"
}

# Events that fail all retries land here instead of vanishing.
resource "aws_sqs_queue" "events_dlq" {
  name                      = "${local.name}-events-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

data "aws_iam_policy_document" "events_dlq" {
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.events_dlq.arn]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:events:${var.aws_region}:${local.account_id}:rule/${aws_cloudwatch_event_bus.main.name}/*"]
    }
  }
}

resource "aws_sqs_queue_policy" "events_dlq" {
  queue_url = aws_sqs_queue.events_dlq.id
  policy    = data.aws_iam_policy_document.events_dlq.json
}

# Anonymous upload -> Media Guard moderates it.
resource "aws_cloudwatch_event_rule" "anonymous_upload" {
  name           = "${local.name}-anonymous-upload"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.ingest"]
    "detail-type" = ["media.uploaded.anonymous"]
  })
}

resource "aws_cloudwatch_event_target" "guard" {
  rule           = aws_cloudwatch_event_rule.anonymous_upload.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_lambda_function.guard.arn

  retry_policy {
    maximum_retry_attempts       = 3
    maximum_event_age_in_seconds = 3600
  }

  dead_letter_config {
    arn = aws_sqs_queue.events_dlq.arn
  }
}

# Cleared or trusted upload -> Media Catalog creates the asset.
resource "aws_cloudwatch_event_rule" "ready_for_catalog" {
  name           = "${local.name}-ready-for-catalog"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    "detail-type" = ["media.guard.approved", "media.uploaded.authenticated"]
    source        = ["frys.guard", "frys.ingest"]
  })
}

resource "aws_cloudwatch_event_target" "catalog" {
  rule           = aws_cloudwatch_event_rule.ready_for_catalog.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_lambda_function.catalog.arn

  retry_policy {
    maximum_retry_attempts       = 3
    maximum_event_age_in_seconds = 3600
  }

  dead_letter_config {
    arn = aws_sqs_queue.events_dlq.arn
  }
}

resource "aws_lambda_permission" "guard_from_events" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.guard.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.anonymous_upload.arn
}

resource "aws_lambda_permission" "catalog_from_events" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.catalog.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.ready_for_catalog.arn
}

# A photo is cataloged -> Asset Studio makes its post images. Studio runs after the
# catalog step finished, so a Studio failure cannot undo or block it. Failed events
# are retried, then kept in the dead-letter queue.
resource "aws_cloudwatch_event_rule" "studio_auto_crop" {
  name           = "${local.name}-studio-auto-crop"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.catalog"]
    "detail-type" = ["catalog.asset.created"]
    detail        = { media_type = ["photo"] }
  })
}

resource "aws_cloudwatch_event_target" "studio_auto_crop" {
  rule           = aws_cloudwatch_event_rule.studio_auto_crop.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  arn            = aws_lambda_function.api["studio"].arn

  retry_policy {
    maximum_retry_attempts       = 3
    maximum_event_age_in_seconds = 3600
  }

  dead_letter_config {
    arn = aws_sqs_queue.events_dlq.arn
  }
}

resource "aws_lambda_permission" "studio_from_events" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api["studio"].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.studio_auto_crop.arn
}
