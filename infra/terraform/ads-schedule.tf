# Ads manager (slice A3b): the hourly platform-truth check. OFF by default.
# The executor handler runs the sweep (truth check, caps, stuck jobs) for any event that has no "Records" (D1 handover).
# Turn on last, after the executor works: var.ads_truth_check_enabled = true. The check still honours the DB flags.

variable "ads_truth_check_enabled" {
  description = "Enable the hourly EventBridge rule that runs the ads platform-truth check on the executor. false = rule exists but is DISABLED."
  type        = bool
  default     = false
}

variable "ads_truth_check_schedule" {
  description = "Schedule of the truth check. The platform call budget (960 a day per platform) allows hourly; do not go faster without checking it."
  type        = string
  default     = "rate(1 hour)"
}

resource "aws_cloudwatch_event_rule" "ads_truth_check" {
  name                = "${local.name}-ads-truth-check"
  description         = "Hourly check that what is live on the ad platforms matches the database (runs the ads executor sweep)."
  schedule_expression = var.ads_truth_check_schedule
  state               = var.ads_truth_check_enabled ? "ENABLED" : "DISABLED"
}

resource "aws_cloudwatch_event_target" "ads_truth_check" {
  rule  = aws_cloudwatch_event_rule.ads_truth_check.name
  arn   = aws_lambda_function.ads_executor.arn
  input = jsonencode({ source = "ads.truth-check" })
}

resource "aws_lambda_permission" "ads_truth_check" {
  statement_id  = "AllowEventBridgeTruthCheck"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ads_executor.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.ads_truth_check.arn
}
