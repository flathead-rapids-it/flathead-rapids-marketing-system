# Delete forever: Media Catalog announces catalog.asset.purged -> Asset Studio removes that
# photo's post images (files and rows, manual crops included). Same pattern as
# studio_auto_crop in eventbridge.tf: retried, then kept in the dead-letter queue.
# No new IAM: catalog already has s3:DeleteObject on the library bucket and studio on variants/*.
resource "aws_cloudwatch_event_rule" "studio_purge" {
  name           = "${local.name}-studio-purge"
  event_bus_name = aws_cloudwatch_event_bus.main.name

  event_pattern = jsonencode({
    source        = ["frys.catalog"]
    "detail-type" = ["catalog.asset.purged"]
  })
}

resource "aws_cloudwatch_event_target" "studio_purge" {
  rule           = aws_cloudwatch_event_rule.studio_purge.name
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

resource "aws_lambda_permission" "studio_from_purge" {
  statement_id  = "AllowEventBridgePurge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api["studio"].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.studio_purge.arn
}
